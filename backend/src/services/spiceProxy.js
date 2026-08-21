'use strict'

const net = require('node:net')
const db = require('../db/knex')
const hostInventory = require('./hostInventory')
const { acumularDesdeYa } = require('./consolePipe')

/**
 * Proxy de la consola grafica: bytes crudos entre el WebSocket del navegador y
 * el puerto SPICE de la VM, que libvirt deja en `127.0.0.1` y que nunca sale
 * del host.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACE FALTA UN PROXY
 * ------------------------------------------------------------------------
 *
 * SPICE no habla WebSocket: es TCP pelado. El navegador no puede abrir un
 * socket TCP, asi que alguien tiene que traducir. Es lo mismo que hacia el proxy
 * que este archivo reemplaza, y por el mismo motivo.
 *
 * ------------------------------------------------------------------------
 * LA DIFERENCIA QUE IMPORTA: UN CANAL, UNA CONEXION
 * ------------------------------------------------------------------------
 *
 * El protocolo anterior usaba un solo socket. SPICE abre **una conexion TCP por
 * canal** -- main,
 * display, inputs, cursor, playback --, asi que el navegador abre VARIOS
 * WebSockets contra la misma URL y cada uno cae aca por separado.
 *
 * Esta funcion no necesita saberlo: cada llamada abre su propio socket y lo
 * empalma con su propio WebSocket. Lo que si hubo que cambiar por esto es el
 * TICKET, que era de un solo uso y dejaba conectar solo al primer canal (ver
 * `consoleTickets.js`).
 *
 * El puerto se relev a en vivo con `describeDomain` y no se lee de la fila de la
 * base, porque libvirt lo reasigna con `autoport='yes'` en cada arranque.
 */
/**
 * Empalma un WebSocket con un socket TCP, en los dos sentidos.
 *
 */
function empalmar (ws, socket) {
  const cleanup = () => {
    socket.destroy()
    if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close()
  }

  ws.on('message', (data) => {
    if (!socket.destroyed) socket.write(data)
  })
  socket.on('data', (data) => { if (ws.readyState === ws.OPEN) ws.send(data) })

  ws.on('close', () => socket.destroy())
  ws.on('error', cleanup)
  socket.on('close', cleanup)
  return cleanup
}

function attach (ws, vmId) {
  // SINCRONO y antes de cualquier `await`. El porque, en `consolePipe.js`: en
  // SPICE habla primero el cliente, y averiguar el puerto lleva su tiempo.
  const volcar = acumularDesdeYa(ws)
  return conectar(ws, vmId, volcar).catch((err) => {
    if (ws.readyState === ws.OPEN) ws.close(1011, 'Error interno de la consola')
    throw err
  })
}

async function conectar (ws, vmId, volcar) {
  const vm = await db('vms').where({ id: vmId }).first()
  if (!vm) return ws.close(1011, 'La VM ya no existe')

  const info = await hostInventory.describeDomain(vm.name).catch(() => null)
  if (!info || !info.spice_port) return ws.close(1011, 'La consola no esta disponible (la VM esta apagada?)')

  const socket = net.connect({ host: '127.0.0.1', port: info.spice_port })

  // Sin esto, cada mensaje chico del canal de inputs espera hasta 40 ms a que
  // Nagle junte otro. En una consola remota eso es latencia visible al escribir:
  // se teclea y las letras aparecen a tirones.
  socket.setNoDelay(true)

  empalmar(ws, socket)
  // Lo que el cliente mando mientras se averiguaba el puerto. Escribir en un
  // `net.Socket` que todavia esta conectando es valido: Node lo encola y lo
  // manda al establecerse la conexion.
  volcar((data) => socket.write(data))

  // El error de conexion se distingue del resto: es el unico que tiene un motivo
  // que le sirva a quien esta mirando la pantalla.
  socket.once('error', (err) => {
    if (socket.connecting) ws.close(1011, 'No se pudo conectar a la consola de la VM')
    else console.warn(`[consola] ${vm.name}: se corto la conexion -- ${err.message}`)
  })
}

module.exports = { attach, empalmar }
