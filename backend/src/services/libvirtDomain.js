'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const config = require('../config')
const hostInventory = require('./hostInventory')

/**
 * Escritura sobre libvirt via shell-out a `virsh`, consistente con el patron
 * de solo-lectura ya usado en `hostInventory.js`. Sin `node-libvirt`: evita
 * dependencias nativas que compilar en el host.
 */

function runVirsh (args, { timeoutMs = config.infra.virshTimeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'virsh',
      ['-c', config.infra.libvirtUri, ...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          if (err.killed) return reject(new Error(`virsh ${args[0]} agoto el timeout de ${timeoutMs}ms`))
          return reject(new Error(`virsh ${args.join(' ')} fallo: ${(stderr || err.message).trim()}`))
        }
        resolve(stdout)
      }
    )
  })
}

/**
 * Define un dominio a partir de su XML (no lo arranca). Devuelve el UUID
 * confirmado. Se escribe a un archivo temporal en vez de pasar por stdin:
 * `virsh define /dev/stdin` falla porque virsh necesita poder reabrir/seekear
 * el archivo, algo que una tuberia no soporta.
 */
async function defineDomain (xml) {
  const tmpPath = path.join(os.tmpdir(), `vpscp-domain-${process.pid}-${Date.now()}.xml`)
  await fs.writeFile(tmpPath, xml)
  try {
    await runVirsh(['define', tmpPath])
  } finally {
    await fs.unlink(tmpPath).catch(() => {})
  }
  const out = await runVirsh(['domuuid', extractName(xml)])
  return out.trim()
}

/**
 * Cambia UN dispositivo del dominio, sin tocar el resto del XML.
 *
 * Es la operacion que hace falta para mover una VM de bridge sin regenerarle el
 * dominio entero. Para una VM adoptada del host -- que tiene configuracion que
 * el generador del panel no conoce -- redefinir todo le borraria esa
 * configuracion; esto solo reemplaza el dispositivo que se le pasa.
 *
 * Solo `--config`: cambiar el bridge de una interfaz en caliente le arranca la
 * red de abajo al huesped sin avisarle, y la migracion exige la VM apagada de
 * todas formas.
 */
async function updateDevice (name, deviceXml) {
  const tmpPath = path.join(os.tmpdir(), `vpscp-device-${process.pid}-${Date.now()}.xml`)
  await fs.writeFile(tmpPath, deviceXml)
  try {
    await runVirsh(['update-device', name, tmpPath, '--config'])
  } finally {
    await fs.unlink(tmpPath).catch(() => {})
  }
}

function extractName (xml) {
  const m = xml.match(/<name>([^<]+)<\/name>/)
  if (!m) throw new Error('XML de dominio sin <name>')
  return m[1]
}

/**
 * Bandera de arranque automatico del dominio (`virsh autostart`), que es la que
 * decide si la VM vuelve sola cuando se reinicia el HOST.
 *
 * Es a proposito que el "estado deseado" de encendido viva aca y no en una
 * columna de la base: lo aplica libvirtd al arrancar, sin que el backend tenga
 * que estar vivo ni llegar a tiempo. Una columna nuestra solo serviria si algo
 * la leyera despues de un corte de luz, y justo despues de un corte de luz no
 * hay nada nuestro corriendo.
 *
 * `on_reboot=restart` del XML (`libvirtXml.js`) NO cubre esto: es el reinicio
 * pedido desde ADENTRO del huesped.
 */
async function setAutostart (name, activo) {
  await runVirsh(['autostart', name, ...(activo ? [] : ['--disable'])])
}

/** Los dominios que hoy tienen el arranque automatico puesto. */
async function autostartDomains () {
  const out = await runVirsh(['list', '--all', '--autostart', '--name'])
  return new Set(out.split('\n').map(l => l.trim()).filter(Boolean))
}

/**
 * La bandera sigue a la INTENCION, y por eso se marca aca abajo y no en cada
 * ruta: encender por el panel es pedir que la VM este encendida, y apagarla por
 * el panel es pedir que se quede apagada. Puesto en las rutas, el proximo camino
 * que llame a `startDomain` se olvida y nadie se entera hasta el siguiente corte
 * de luz.
 *
 * Nunca tumba la operacion: que no se pueda escribir un symlink en
 * /etc/libvirt/qemu/autostart no es motivo para que falle un encendido.
 */
async function marcarArranqueAutomatico (name, activo) {
  try {
    await setAutostart(name, activo)
  } catch (err) {
    console.warn(`[autostart] ${name}: no se pudo ${activo ? 'poner' : 'sacar'} el arranque automatico: ${err.message}`)
  }
}

async function startDomain (name) {
  await runVirsh(['start', name])
  await marcarArranqueAutomatico(name, true)
}

async function destroyDomain (name) {
  await runVirsh(['destroy', name])
  await marcarArranqueAutomatico(name, false)
}

async function rebootDomain (name) {
  await runVirsh(['reboot', name])
}

/** Apagado ordenado, con espera activa hasta `shut off` o timeout (sin forzar). */
async function shutdownDomain (name, { waitMs = config.infra.virshShutdownTimeoutMs, pollMs = 2000 } = {}) {
  await runVirsh(['shutdown', name])
  // Antes de la espera: la intencion ya esta expresada, y si el huesped tarda
  // mas que el timeout -Windows lo hace- la VM termina apagada igual.
  await marcarArranqueAutomatico(name, false)
  const deadline = Date.now() + waitMs
  while (Date.now() < deadline) {
    const state = await hostInventory.domainState(name)
    if (state === 'shut off') return { stopped: true }
    await new Promise(r => setTimeout(r, pollMs))
  }
  return { stopped: false }
}

/**
 * Apagado para una suspension: pide el apagado ordenado y, si el huesped no
 * responde en 10 s, lo fuerza.
 *
 * Existe como funcion propia porque hay dos caminos que suspenden -la
 * suspension manual de un administrador y la automatica por falta de creditos-
 * y tienen que apagar igual. Duplicado, uno de los dos termina forzando de mas
 * o dejando la VM encendida "suspendida".
 */
async function stopForSuspension (name) {
  const state = await hostInventory.domainState(name)
  // La bandera se saca SIEMPRE, incluso si ya estaba apagada: una VM suspendida
  // no puede volver sola en el proximo reinicio del host, y llegar aca con la
  // VM ya apagada es justo el caso en que nadie mas la iba a sacar.
  await marcarArranqueAutomatico(name, false)
  if (state !== 'running') return { alreadyStopped: true }
  const { stopped } = await shutdownDomain(name, { waitMs: 10000 })
  if (!stopped) await destroyDomain(name)
  return { alreadyStopped: false, forced: !stopped }
}

/**
 * Cambia el medio de la bandeja de instalacion (`sdc`) de un dominio VIVO.
 *
 * Solo `--live`: la configuracion persistente ya la deja escrita el redefine del
 * XML completo, y pasarle ademas `--config` haria que dos caminos escriban lo
 * mismo con la posibilidad de discrepar.
 *
 * El target esta clavado en el codigo y no se recibe por parametro: es una
 * constante del generador de XML, y aceptarlo de afuera abriria la puerta a
 * apuntarle a `vda` -- el disco -- desde una ruta HTTP.
 */
async function insertMedia (name, isoPath) {
  // `--update` y NO `--insert`: `--insert` exige la bandeja vacia y falla con
  // "The disk device 'sdc' already has media" apenas hay algo puesto, que es el
  // caso normal cuando se cambia de un ISO a otro. `--update` expulsa y mete en
  // una sola operacion, y anda igual con la bandeja vacia.
  //
  // Sin `--force` a proposito: si el huesped tiene el CD montado, mantiene la
  // bandeja trabada y forzarla le saca el sistema de archivos de abajo. Es
  // preferible que falle y se lo cuente al usuario.
  await runVirsh(['change-media', name, 'sdc', '--update', isoPath, '--live'])
}

async function ejectMedia (name) {
  await runVirsh(['change-media', name, 'sdc', '--eject', '--live'])
}

/** No borra discos: solo el dominio libvirt. */
async function undefineDomain (name) {
  await runVirsh(['undefine', name, '--nvram'])
}

async function setVcpus (name, vcpus) {
  await runVirsh(['setvcpus', name, String(vcpus), '--config', '--maximum'])
  await runVirsh(['setvcpus', name, String(vcpus), '--config'])
}

async function setMemory (name, memoryMb) {
  const kib = String(memoryMb * 1024)
  await runVirsh(['setmaxmem', name, kib, '--config'])
  await runVirsh(['setmem', name, kib, '--config'])
}

/**
 * Renombra el dominio y reapunta las rutas de sus archivos.
 *
 * Dos pasos y en este orden:
 *
 *  1. `virsh domrename`, que es la unica forma correcta de cambiarle el nombre a
 *     un dominio. NO sirve definir un XML con nombre nuevo: libvirt indexa por
 *     UUID, asi que ese define renombraria el dominio existente en vez de crear
 *     otro -- y el `undefine` del nombre viejo terminaria borrando el mismo.
 *  2. `define` sobre el ya renombrado (mismo UUID y mismo nombre, o sea una
 *     actualizacion en el lugar) para reescribir las rutas. `domrename` no las
 *     toca, y en este panel el qcow2 y el seed llevan el nombre de la VM
 *     adentro: sin este paso la VM renombrada seguiria arrancando el disco viejo
 *     y el proximo borrado dejaria archivos huerfanos.
 *
 * Solo sobre dominios apagados: `domrename` rechaza los que estan corriendo.
 */
async function renameDomain (oldName, newName, replacements = []) {
  await runVirsh(['domrename', oldName, newName])

  if (!replacements.length) return

  let xml = await runVirsh(['dumpxml', newName])
  for (const { from, to } of replacements) xml = xml.split(from).join(to)
  await defineDomain(xml)
}

module.exports = {
  renameDomain,
  runVirsh,
  setAutostart,
  autostartDomains,
  defineDomain,
  startDomain,
  destroyDomain,
  rebootDomain,
  shutdownDomain,
  stopForSuspension,
  insertMedia,
  ejectMedia,
  updateDevice,
  undefineDomain,
  setVcpus,
  setMemory,
  domainState: hostInventory.domainState
}
