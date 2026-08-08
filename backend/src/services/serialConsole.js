'use strict'

const fs = require('node:fs')
const db = require('../db/knex')
const hostInventory = require('./hostInventory')
const libvirtDomain = require('./libvirtDomain')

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

async function attach (ws, vmId) {
  const vm = await db('vms').where({ id: vmId }).first()
  if (!vm) return ws.close(1011, 'La VM ya no existe')

  const state = await hostInventory.domainState(vm.name)
  if (state !== 'running') return ws.close(1011, 'La VM debe estar encendida para abrir la consola')

  const path = await ptyPath(vm.name).catch(() => null)
  if (!path) return ws.close(1011, 'Esta VM no tiene consola serie configurada')

  let fd
  try {
    fd = fs.openSync(path, 'r+')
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
  ws.on('message', (data) => { if (!closed) writeStream.write(data.toString()) })
  ws.on('close', cleanup)
  ws.on('error', cleanup)
}

module.exports = { attach }
