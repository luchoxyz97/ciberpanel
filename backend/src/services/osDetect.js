'use strict'

/**
 * Determina que sistema operativo corre una VM y, en consecuencia, por donde
 * se administra: SSH (22) o RDP (3389).
 *
 * Antes esto se deducia de `os_templates.os_family`, lo que fallaba en las dos
 * situaciones mas comunes: las VMs adoptadas no tienen plantilla, y una VM
 * creada desde una plantilla Linux puede haber sido reinstalada por dentro.
 * El resultado era el panel ofreciendo "Descargar .rdp" contra un huesped
 * Linux -> el cliente RDP mostraba un error de autenticacion enganoso.
 *
 * Estrategia, de mas a menos confiable:
 *   1. qemu-guest-agent: lo dice el propio huesped, no se discute.
 *   2. Sondeo de puertos: quien contesta en 3389 es Windows, en 22 es Linux.
 *   3. La familia de la plantilla de origen, si la hay.
 */

const net = require('node:net')
const db = require('../db/knex')
const guestAgent = require('./guestAgent')

const SSH_PORT = 22
const RDP_PORT = 3389
const PROBE_TIMEOUT_MS = 2500

/** True si algo acepta una conexion TCP en ese puerto. */
function probePort (host, port, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const socket = new net.Socket()
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }

    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
    socket.connect(port, host)
  })
}

/**
 * Detecta el SO de una VM sin escribir en la base.
 * @param {object} vm - fila de `vms` (necesita name, y opcionalmente la IP)
 * @param {string|null} host - IP alcanzable de la VM, para el sondeo
 * @param {'linux'|'windows'|null} templateFamily - familia de la plantilla de origen
 * @returns {Promise<{family:string, name:string|null, remotePort:number|null, source:string}>}
 */
async function detect (vm, host, templateFamily = null) {
  // 1. Guest agent -- la fuente de verdad cuando esta disponible.
  const info = await guestAgent.osInfo(vm.name)
  if (info) {
    return {
      family: info.family,
      name: info.name,
      remotePort: info.family === 'windows' ? RDP_PORT : SSH_PORT,
      source: 'guest-agent'
    }
  }

  // 2. Sondeo de puertos. Se prueban los dos en paralelo: si contestan ambos
  // (Windows con un servidor OpenSSH instalado) gana RDP, que es la via de
  // administracion nativa de esa plataforma.
  if (host) {
    const [rdpOpen, sshOpen] = await Promise.all([
      probePort(host, RDP_PORT),
      probePort(host, SSH_PORT)
    ])
    if (rdpOpen) return { family: 'windows', name: null, remotePort: RDP_PORT, source: 'port-probe' }
    if (sshOpen) return { family: 'linux', name: null, remotePort: SSH_PORT, source: 'port-probe' }
  }

  // 3. La plantilla de origen.
  if (templateFamily) {
    return {
      family: templateFamily,
      name: null,
      remotePort: templateFamily === 'windows' ? RDP_PORT : SSH_PORT,
      source: 'template'
    }
  }

  return { family: 'unknown', name: null, remotePort: null, source: 'none' }
}

/**
 * Detecta y persiste en `vms`. Solo pisa `os_name` si se obtuvo uno nuevo, para
 * no borrar un nombre bueno detectado antes cuando ahora solo hubo sondeo.
 */
async function detectAndPersist (vm, host, templateFamily = null) {
  const result = await detect(vm, host, templateFamily)
  if (result.family === 'unknown') return result

  const patch = {
    os_family: result.family,
    remote_port: result.remotePort,
    os_detected_at: db.fn.now(),
    updated_at: db.fn.now()
  }
  if (result.name) patch.os_name = result.name

  await db('vms').where({ id: vm.id }).update(patch)
  return result
}

module.exports = { detect, detectAndPersist, probePort, SSH_PORT, RDP_PORT }
