'use strict'

const net = require('node:net')
const db = require('../db/knex')
const hostInventory = require('./hostInventory')

/**
 * Proxya bytes crudos entre el WebSocket (RFB de noVNC en el navegador) y el
 * puerto VNC real de la VM, que libvirt deja en `127.0.0.1` (nunca expuesto
 * fuera del host -- ver `graphics vnc listen='127.0.0.1'` en el XML de las 3
 * VMs adoptadas). El puerto se relev a en vivo (`describeDomain`, no
 * `vms.vnc_port` de la base) porque libvirt lo reasigna con `autoport='yes'`
 * en cada arranque.
 */
async function attach (ws, vmId) {
  const vm = await db('vms').where({ id: vmId }).first()
  if (!vm) return ws.close(1011, 'La VM ya no existe')

  const info = await hostInventory.describeDomain(vm.name).catch(() => null)
  if (!info || !info.vnc_port) return ws.close(1011, 'VNC no disponible (la VM esta apagada?)')

  const socket = net.connect({ host: '127.0.0.1', port: info.vnc_port })

  const cleanup = () => {
    socket.destroy()
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close()
  }

  socket.on('connect', () => {
    ws.on('message', (data) => socket.write(data))
    socket.on('data', (data) => { if (ws.readyState === ws.OPEN) ws.send(data) })
    ws.on('close', () => socket.destroy())
    socket.on('close', cleanup)
    socket.on('error', cleanup)
    ws.on('error', cleanup)
  })

  socket.on('error', () => ws.close(1011, 'No se pudo conectar al VNC de la VM'))
}

module.exports = { attach }
