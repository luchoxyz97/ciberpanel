'use strict'

/**
 * Wrapper sobre `virsh qemu-agent-command`: es el unico canal que permite
 * preguntarle cosas al huesped sin depender de que su red funcione (viaja por
 * un virtio-serial, no por TCP).
 *
 * Todo lo de aca es best-effort: si la VM esta apagada, el agente no esta
 * instalado o no responde, se devuelve `null` y el que llama decide el
 * fallback. Nunca lanza por "no hay agente" -- eso es un estado esperado, no
 * un error.
 */

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const config = require('../config')

const exec = promisify(execFile)

// El agente puede estar colgado dentro del huesped; sin timeout `virsh` espera
// para siempre y se lleva puesto el request HTTP que lo invoco.
const AGENT_TIMEOUT_S = 5

async function command (domain, payload) {
  try {
    const { stdout } = await exec('virsh', [
      '-c', config.infra.libvirtUri,
      'qemu-agent-command', '--timeout', String(AGENT_TIMEOUT_S),
      domain, JSON.stringify(payload)
    ], { timeout: (AGENT_TIMEOUT_S + 3) * 1000, maxBuffer: 4 * 1024 * 1024 })

    const parsed = JSON.parse(stdout)
    return parsed.return !== undefined ? parsed.return : parsed
  } catch {
    return null
  }
}

/** True si el agente contesta un ping. Barato: sirve de guard antes de insistir. */
async function isResponsive (domain) {
  return (await command(domain, { execute: 'guest-ping' })) !== null
}

/**
 * Info de SO reportada por el propio huesped.
 * @returns {Promise<{family:'linux'|'windows', name:string}|null>}
 */
async function osInfo (domain) {
  const info = await command(domain, { execute: 'guest-get-osinfo' })
  if (!info) return null

  // `id` es 'mswindows' en Windows y la distro ('ubuntu', 'debian'...) en Linux.
  const id = String(info.id || '').toLowerCase()
  const family = id.includes('mswindows') || id.includes('windows') ? 'windows' : 'linux'

  // `pretty-name` ya trae la version adentro ("AlmaLinux 10.2 (Lavender Lion)");
  // concatenarle `version` la repetia. Solo se completa con la version cuando
  // se cae al `name` pelado, que no la incluye.
  const name = (info['pretty-name'] ||
    [info.name, info.version].filter(Boolean).join(' ')).trim() || null

  return { family, name }
}

/**
 * Interfaces de red vistas DESDE ADENTRO de la VM: nombre real del adaptador,
 * MAC y direcciones con su prefijo. Es la unica fuente fiable de la mascara de
 * subred real, porque la configuracion vive en el huesped (no hay DHCP que
 * consultar, la IP se inyecta por cloud-init).
 *
 * @returns {Promise<Array<{name:string, mac:string|null, addresses:Array}>|null>}
 */
async function networkInterfaces (domain) {
  const list = await command(domain, { execute: 'guest-network-get-interfaces' })
  if (!Array.isArray(list)) return null

  return list.map((iface) => ({
    name: iface.name,
    mac: iface['hardware-address'] || null,
    addresses: (iface['ip-addresses'] || []).map((a) => ({
      family: a['ip-address-type'] === 'ipv6' ? 'ipv6' : 'ipv4',
      address: a['ip-address'],
      prefix_len: a.prefix
    }))
  }))
}

/**
 * Ejecuta un programa dentro del huesped y espera su resultado.
 *
 * `guest-exec` es asincrono: devuelve un pid y hay que sondear
 * `guest-exec-status` hasta que el proceso termina. Viaja por el virtio-serial,
 * asi que funciona aunque la VM no tenga red -- que es justamente cuando hace
 * falta.
 *
 * @returns {Promise<{exitcode:number, out:string, err:string}|null>}
 */
async function guestExec (domain, path, args = [], { timeoutMs = 120_000 } = {}) {
  const started = await command(domain, {
    execute: 'guest-exec',
    arguments: { path, arg: args, 'capture-output': true }
  })
  if (!started || started.pid === undefined) return null

  const decode = (b64) => (b64 ? Buffer.from(b64, 'base64').toString('utf8') : '')
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000))
    const status = await command(domain, { execute: 'guest-exec-status', arguments: { pid: started.pid } })
    if (status && status.exited) {
      return {
        exitcode: status.exitcode,
        out: decode(status['out-data']),
        err: decode(status['err-data'])
      }
    }
  }
  return null
}

/** Ejecuta un script PowerShell (pasado como texto) dentro de un huesped Windows. */
async function powershell (domain, script, opts) {
  return guestExec(domain, 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], opts)
}

/**
 * Esperas en vuelo, por dominio.
 *
 * Encender la misma VM dos veces lanzaba dos bucles de sondeo concurrentes
 * preguntandole lo mismo al mismo agente. Compartir la promesa hace que el
 * segundo encendido se cuelgue de la espera del primero.
 */
const esperasEnVuelo = new Map()

/**
 * Espera a que el agente conteste. Devuelve false si se agota el plazo.
 *
 * El intervalo crece: 5, 10, 20, 40 segundos, con tope. Si el agente esta ahi
 * contesta en el primer sondeo o en el segundo; si no esta -- una plantilla sin
 * qemu-guest-agent, un huesped que no arranco-- el bucle plano gastaba 84
 * procesos `virsh` a lo largo de siete minutos preguntando cada cinco segundos
 * algo que ya se sabia. Con el backoff son una docena, y el caso bueno no se
 * entera de la diferencia.
 */
async function waitUntilReady (domain, { timeoutMs = 300_000, intervalMs = 5000, maxIntervalMs = 40_000 } = {}) {
  const enVuelo = esperasEnVuelo.get(domain)
  if (enVuelo) {
    // Colgarse de la espera en vuelo NO puede ignorar el plazo de este llamador:
    // el alta de una VM Windows deja corriendo una espera de 420 s en segundo
    // plano, y el boton "Reparar red" -- que pide 45 s por ser interactivo--
    // caia dentro de esa y bloqueaba el request HTTP siete minutos. Con
    // Cloudflare adelante eso es un 524 seguro (corta a los 100 s). Se comparte
    // el sondeo, pero cada llamador se rinde a su propio plazo.
    let plazo
    const porPlazo = new Promise((resolve) => { plazo = setTimeout(() => resolve(false), timeoutMs) })
    return Promise.race([enVuelo, porPlazo]).finally(() => clearTimeout(plazo))
  }

  const espera = (async () => {
    const deadline = Date.now() + timeoutMs
    let espaciado = intervalMs
    while (Date.now() < deadline) {
      if (await isResponsive(domain)) return true

      // La pausa NO puede pasarse del plazo. El bucle solo lo comprobaba al
      // empezar cada vuelta, asi que un espaciado de 40 s arrancado justo antes
      // del vencimiento lo desbordaba por casi ese mismo tiempo: medido, el
      // endpoint interactivo de 45 s tardaba 75 s y su peor caso rozaba los
      // 93 s -- demasiado cerca del corte de 100 s de Cloudflare.
      const resta = deadline - Date.now()
      if (resta <= 0) break
      await new Promise((r) => setTimeout(r, Math.min(espaciado, resta)))
      espaciado = Math.min(espaciado * 2, maxIntervalMs)
    }
    return false
  })().finally(() => esperasEnVuelo.delete(domain))

  esperasEnVuelo.set(domain, espera)
  return espera
}

module.exports = { command, isResponsive, osInfo, networkInterfaces, guestExec, powershell, waitUntilReady }
