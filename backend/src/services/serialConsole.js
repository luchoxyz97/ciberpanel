'use strict'

const fs = require('node:fs')
const db = require('../db/knex')
const hostInventory = require('./hostInventory')
const libvirtDomain = require('./libvirtDomain')
const { acumularDesdeYa } = require('./consolePipe')

/**
 * Consola de texto "SSH" del panel: en realidad es la consola serie de
 * libvirt (mismo mecanismo que `virsh console`), no un cliente SSH real --
 * el panel no guarda credenciales del SO de cada VM, asi que no hay con que
 * autenticar un SSH de verdad. La consola serie es out-of-band (funciona
 * aunque la red de la VM este caida) y ya viene definida en las 3 VMs
 * adoptadas (`<console type='pty'>`, canal isa-serial). Se abre el `pty`
 * esclavo que QEMU ya tiene creado y se proxean los bytes tal cual al
 * WebSocket -- no hace falta libvirt para leer/escribir ahi, es un char
 * device del host como cualquier otro.
 */
async function ptyPath (name) {
  const xml = await libvirtDomain.runVirsh(['dumpxml', name])
  const m = xml.match(/<console[^>]*type='pty'[\s\S]*?<source path='([^']+)'/)
  return m ? m[1] : null
}

/**
 * Abre el pty esclavo de QEMU. Vive aparte de `attach` para que la regresion que
 * importa se pueda probar sin base y sin WebSocket: lo unico que hay que sostener
 * aca son las FLAGS.
 *
 * `O_NOCTTY` explicito, y por eso no se puede usar el modo `'r+'`: este pty es una
 * TERMINAL, no un archivo comun. Si la abre un lider de sesion que todavia no tiene
 * terminal de control, el kernel se la asigna como terminal de control de la sesion
 * entera. El backend cumple las dos condiciones POR SER UN SERVICIO DE SYSTEMD
 * --systemd le hace `setsid()`, asi que el proceso principal arranca como lider de
 * sesion y sin tty-- y entonces el pty de una VM cualquiera quedaba adoptado como la
 * terminal de login del panel.
 *
 * Desde ahi, cuando muere el QEMU de esa VM se cierra el maestro del pty y el kernel
 * manda SIGHUP a la sesion. Node no trae handler de SIGHUP: el proceso se moria en el
 * acto y sin escribir una linea. Y como systemd cuenta SIGHUP como salida limpia,
 * `Restart=on-failure` tampoco lo levantaba.
 *
 * Incidente del 10/08/2026: una consola serie abierta a las 18:13 tiro abajo la API a
 * las 23:19 --cuando se apago esa VM-- y quedo caida casi diez horas.
 *
 * Cerrar el fd no desarma nada, porque la asociacion vive en la SESION y no en el
 * descriptor; y la toma la PRIMERA consola de cada arranque, porque la regla exige "no
 * tiene terminal de control" y las siguientes ya no la desplazan. No alcanza con cerrar
 * prolijo: hay que no adoptarla nunca.
 *
 * Se mantiene lectura Y escritura (`O_RDWR`): la consola del panel es interactiva, y
 * abrirla de solo lectura la dejaria sin poder tipear.
 */
function abrirPty (path) {
  return fs.openSync(path, fs.constants.O_RDWR | fs.constants.O_NOCTTY)
}

function attach (ws, vmId) {
  // SINCRONO y antes de cualquier `await`. El porque esta en `consolePipe.js`:
  // la pantalla manda un Enter apenas abre -- para que el getty redibuje el
  // prompt-- y averiguar el pty lleva un `virsh dumpxml`. Sin esto ese Enter se
  // perdia, y la consola quedaba en blanco hasta que el usuario tocara una
  // tecla: exactamente el sintoma que ese Enter venia a evitar.
  const volcar = acumularDesdeYa(ws)
  return conectar(ws, vmId, volcar).catch((err) => {
    if (ws.readyState === ws.OPEN) ws.close(1011, 'Error interno de la consola')
    throw err
  })
}

async function conectar (ws, vmId, volcar) {
  const vm = await db('vms').where({ id: vmId }).first()
  if (!vm) return ws.close(1011, 'La VM ya no existe')

  const state = await hostInventory.domainState(vm.name)
  if (state !== 'running') return ws.close(1011, 'La VM debe estar encendida para abrir la consola')

  const path = await ptyPath(vm.name).catch(() => null)
  if (!path) return ws.close(1011, 'Esta VM no tiene consola serie configurada')

  let fd
  try {
    fd = abrirPty(path)
  } catch {
    return ws.close(1011, 'No se pudo abrir la consola serie')
  }

  const readStream = fs.createReadStream(null, { fd, autoClose: false })
  const writeStream = fs.createWriteStream(null, { fd, autoClose: false })

  // `autoClose: false` en ambos streams: el unico que cierra el fd es
  // `cleanup()`, una sola vez. Sin el listener de 'error' en cada stream,
  // cualquier error (incluida una carrera de cierre) es un 'error' de
  // EventEmitter sin oyentes -- Node lo relanza como excepcion no capturada
  // y tira abajo TODO el proceso del backend, no solo esta consola (bug real
  // detectado en la verificacion: un client cerrando la pestana del
  // navegador colgaba la API entera).
  let closed = false
  const cleanup = () => {
    if (closed) return
    closed = true
    readStream.destroy()
    writeStream.destroy()
    try { fs.closeSync(fd) } catch { /* ya cerrado */ }
  }

  readStream.on('data', (chunk) => { if (ws.readyState === ws.OPEN) ws.send(chunk.toString('utf8')) })
  readStream.on('error', () => { if (ws.readyState === ws.OPEN) ws.close(1011, 'Se corto la consola serie'); cleanup() })
  writeStream.on('error', () => cleanup())
  const escribir = (data) => { if (!closed) writeStream.write(data.toString()) }
  ws.on('message', escribir)
  ws.on('close', cleanup)
  ws.on('error', cleanup)

  volcar(escribir)
}

module.exports = { attach, abrirPty }
