'use strict'

const crypto = require('node:crypto')

/**
 * Tickets de vida corta para abrir el WebSocket de consola sin pasar el JWT por
 * la URL. `POST /vms/:id/console/ticket` emite uno y el upgrade de
 * `/ws/:kind/:id` lo canjea, asi una URL capturada en los logs de nginx o del
 * navegador no sirve despues. En memoria del proceso: alcanza para el volumen
 * esperado y evita una tabla nueva para algo que vive segundos.
 *
 * **El claim lleva el usuario**, y eso no es decorativo. Sin el, el ticket era
 * un token al portador puro: no se sabia de quien era, asi que no se podia ni
 * revocar al suspender una cuenta, ni verificar en el canje que quien conecta
 * siga teniendo derecho a esa VM. El TTL corto era la unica defensa.
 *
 * ------------------------------------------------------------------------
 * POR QUE YA NO ES DE UN SOLO USO
 * ------------------------------------------------------------------------
 *
 * Lo era, y con la consola grafica en SPICE dejo de poder serlo: SPICE abre
 * **una conexion por canal** -- main, display, inputs, cursor, playback -- y el
 * navegador levanta un WebSocket para cada una. Con un solo uso conectaba el
 * primer canal y los otros cuatro rebotaban con 401; en pantalla eso se veia
 * como una consola que conecta y se queda negra y muda.
 *
 * Asi que el ticket pasa a valer para unos POCOS canjes dentro de su ventana, y
 * cuantos lo dice quien lo emite. La consola de TEXTO sigue pidiendo uno solo,
 * porque usa una sola conexion: aflojarle el limite seria regalar reusos que no
 * necesita.
 *
 * Lo que sostiene la seguridad no es el contador sino lo que pasa DESPUES:
 * `server.js` revalida en CADA canje, contra la base, que el usuario exista,
 * siga activo y siga teniendo acceso a esa VM. El contador y el TTL solo acotan
 * la ventana.
 */

/** Un canal por conexion, mas margen para que un canal se reconecte solo. */
const USOS_CONSOLA = 8

/**
 * 60 s y no 30: el cliente abre los canales de a uno y el primero tiene que
 * negociar antes de que se sepa que canales hay. Sigue siendo una ventana en la
 * que la pestana ya esta abierta y esperando.
 */
const TTL_MS = 60_000
const tickets = new Map()

/**
 * @param {'console'} kind Queda el parametro aunque hoy haya un solo valor: el
 *   ticket lo lleva adentro y el `upgrade` lo compara contra la ruta, que es lo
 *   que impide canjear en un canal un ticket emitido para otro.
 */
function issue (vmId, kind, userId) {
  const ticket = crypto.randomBytes(24).toString('base64url')
  tickets.set(ticket, {
    vmId,
    kind,
    userId,
    usosRestantes: kind === 'console' ? USOS_CONSOLA : 1,
    expiresAt: Date.now() + TTL_MS
  })
  return ticket
}

/**
 * Devuelve el claim y descuenta un uso. `null` si no existe, si vencio o si ya
 * no le quedan.
 *
 * El ticket se borra en cuanto se agota o se lo encuentra vencido: no queda
 * nada canjeable dando vueltas, que era la propiedad del ticket de un solo uso
 * y la unica que habia que conservar.
 */
function consume (ticket) {
  if (!ticket) return null
  const claim = tickets.get(ticket)
  if (!claim) return null

  if (Date.now() > claim.expiresAt) {
    tickets.delete(ticket)
    return null
  }

  claim.usosRestantes--
  if (claim.usosRestantes <= 0) tickets.delete(ticket)
  return claim
}

/**
 * Invalida los tickets emitidos y todavia no canjeados de un usuario.
 *
 * Se llama junto con la revocacion de refresh tokens -- suspension, cambio de
 * rol, cambio de contrasena. Sin esto quedaba una ventana de 30 segundos en la
 * que una cuenta recien suspendida todavia podia abrir la pantalla de una VM.
 */
function revokeForUser (userId) {
  let revocados = 0
  for (const [t, c] of tickets) {
    if (c.userId === userId) { tickets.delete(t); revocados++ }
  }
  return revocados
}

// Housekeeping de tickets emitidos y nunca reclamados (el usuario cerro la pestana antes de conectar).
setInterval(() => {
  const now = Date.now()
  for (const [t, c] of tickets) if (now > c.expiresAt) tickets.delete(t)
}, 60_000).unref()

module.exports = { issue, consume, revokeForUser, USOS_CONSOLA, TTL_MS }
