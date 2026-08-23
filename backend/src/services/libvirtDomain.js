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
  const tmpPath = path.join(os.tmpdir(), `cibercp-domain-${process.pid}-${Date.now()}.xml`)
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
  const tmpPath = path.join(os.tmpdir(), `cibercp-device-${process.pid}-${Date.now()}.xml`)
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

/**
 * Que hay que hacer para ENCENDER un dominio que esta en `estado`.
 *
 * `running` no es el unico estado activo de libvirt, y esa suposicion costo dos
 * bugs el mismo dia. Este es el primero: `virsh start` sobre un dominio activo
 * falla con «Domain is already active», y el panel lo devolvia como un 500 a
 * alguien que solo habia apretado «Encender».
 *
 *  - `pmsuspended`: la maquina se DURMIO. Windows entra en S3 solo, por el plan
 *    de energia, sin que nadie se lo pida; para libvirt sigue activa. Lo que
 *    corresponde no es arrancarla sino despertarla.
 *  - `paused`: el vCPU esta congelado -- una migracion, un `virsh suspend`, el
 *    disco lleno --. Se reanuda.
 *
 * Pura y exportada porque es donde estuvo el error: el resto de esta funcion
 * habla con `virsh` y no se puede probar sin un host.
 */
function accionParaEncender (estado) {
  if (estado === 'pmsuspended') return 'despertar'
  if (estado === 'paused') return 'reanudar'
  return 'arrancar'
}

async function startDomain (name) {
  const accion = accionParaEncender(await hostInventory.domainState(name))
  if (accion === 'despertar') await runVirsh(['dompmwakeup', name])
  else if (accion === 'reanudar') await runVirsh(['resume', name])
  else await runVirsh(['start', name])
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

/**
 * Que hay que hacer para DESACTIVAR un dominio que esta en `estado`, antes de
 * sacarlo de la definicion.
 *
 *  - `null`  el dominio no existe. No hay nada que hacer.
 *  - `shut off`  ya esta apagado.
 *  - `running`  apagado ordenado, y a la fuerza si no llega a tiempo.
 *  - cualquier otro (`pmsuspended`, `paused`, `crashed`, `idle`, `in shutdown`)
 *    esta ACTIVO pero no hay huesped que atienda un ACPI: se fuerza. Es un
 *    borrado, no un apagado -- no hay nada adentro que preservar.
 */
function accionParaDesactivar (estado) {
  if (!estaActivo(estado)) return 'nada'
  if (estado === 'running') return 'apagar'
  return 'forzar'
}

/**
 * True si libvirt considera al dominio ACTIVO, cualquiera sea su estado.
 *
 * Es la pregunta que media docena de lugares hacian escribiendo
 * `estado === 'running'`, y esa no es la misma pregunta: `running` es uno de los
 * seis estados activos que tiene libvirt. Las otras cinco --- `pmsuspended`,
 * `paused`, `idle`, `in shutdown`, `crashed` --- pasaban por apagadas, y cada
 * lugar donde eso importaba se rompia distinto: el borrado dejaba un dominio
 * huerfano, el formateo y la reinstalacion le sacaban el disco de abajo a un
 * QEMU vivo, el ciclo duro no llegaba a aplicar el XML nuevo, y la publicacion
 * de plantillas copiaba un disco que se estaba escribiendo.
 *
 * `null` -- el dominio no existe -- no es activo.
 */
function estaActivo (estado) {
  return Boolean(estado) && estado !== 'shut off'
}

/**
 * Saca el dominio del host: lo desactiva si hace falta y recien ahi lo borra de
 * la definicion. **No toca discos.**
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON `undefineDomain`
 * ------------------------------------------------------------------------
 *
 * `virsh undefine` sobre un dominio ACTIVO no lo borra y **no falla**: devuelve
 * 0, le saca la configuracion persistente y lo deja vivo como dominio
 * TRANSITORIO. Desde afuera parece que funciono.
 *
 * `deleteVm` hacia exactamente eso, y despues borraba el disco. El 2026-08-22
 * `win11` se habia dormido sola --- Windows entra en S3 por el plan de energia y
 * libvirt la reporta `pmsuspended` ---, asi que la rama `if (state === 'running')`
 * no la apago; el `undefine` la volvio transitoria; el disco se borro por debajo
 * de un QEMU que lo tenia abierto; y la fila de la base se fue. Quedo una VM
 * encendida que el panel ya no conocia, sin disco y sin fila --- el estado
 * inconsistente que reporto el usuario ---.
 *
 * Por eso ademas se COMPRUEBA que haya quedado borrado: `undefine` no lo dice, y
 * un fantasma con el disco abierto es una falla que no se nota hasta que alguien
 * mira `virsh list`.
 *
 * ------------------------------------------------------------------------
 * `duro`: TIRAR DEL CABLE, SIN PEDIR PERMISO
 * ------------------------------------------------------------------------
 *
 * Por defecto esto pide un apagado ACPI y espera `waitMs` a que el huesped
 * obedezca. Eso esta bien cuando adentro hay algo que conviene que se cierre
 * solo.
 *
 * No esta bien cuando el disco se va a borrar dos lineas despues. Ahi la espera
 * no protege nada --- el sistema de archivos que se cierra prolijo se borra
 * igual --- y lo unico que hace es alargar el corte: Windows tarda bastante mas
 * que los diez segundos de gracia en atender un ACPI, asi que la secuencia real
 * era "esperar diez segundos, rendirse, destruir". Diez segundos en los que la
 * pantalla sigue viva y, como reporto el usuario, la musica sigue sonando.
 *
 * Con `duro: true` se va directo a `destroy`, que es el equivalente de sacarle
 * la ficha: QEMU se muere y el dominio queda inactivo en el acto.
 */
async function removeDomain (name, { waitMs = 10_000, duro = false } = {}) {
  const accion = accionParaDesactivar(await hostInventory.domainState(name))
  if (accion === 'apagar' && !duro) {
    const { stopped } = await shutdownDomain(name, { waitMs })
    if (!stopped) await destroyDomain(name)
  } else if (accion !== 'nada') {
    await destroyDomain(name).catch(() => {})
  }

  await undefineDomain(name).catch(() => {})

  // Segunda pasada: si algo sigue vivo, el `undefine` de arriba lo dejo
  // transitorio. Es la unica forma de enterarse.
  if (await hostInventory.domainState(name)) {
    await destroyDomain(name).catch(() => {})
    await undefineDomain(name).catch(() => {})
  }

  const restante = await hostInventory.domainState(name)
  if (restante) {
    // No se lanza: el borrado ya avanzo y la fila se va igual. Pero tiene que
    // quedar dicho, porque de aca en mas el dominio no lo conoce nadie.
    console.error(`[libvirt] ${name} sigue en el host despues de borrarlo (${restante}): quedo un dominio huerfano`)
    return { removed: false, estado: restante }
  }
  return { removed: true, estado: null }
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
  insertMedia,
  ejectMedia,
  updateDevice,
  undefineDomain,
  removeDomain,
  accionParaEncender,
  accionParaDesactivar,
  estaActivo,
  setVcpus,
  setMemory,
  domainState: hostInventory.domainState
}
