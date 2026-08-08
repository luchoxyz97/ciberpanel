'use strict'

const crypto = require('node:crypto')

/**
 * Tickets de un solo uso para abrir el WebSocket de consola (VNC/serie) sin
 * pasar el JWT por la URL. `POST /vms/:id/console/ticket` emite uno, el
 * upgrade de `/ws/:kind/:id` lo consume (se borra al leerlo, sirva o no) --
 * asi una URL capturada en logs de nginx/navegador no es reutilizable.
 * En memoria del proceso: alcanza para el volumen esperado y evita una
 * tabla nueva para algo que vive segundos.
 *
 * **El claim lleva el usuario**, y eso no es decorativo. Sin el, el ticket era
 * un token al portador puro: no se sabia de quien era, asi que no se podia ni
 * revocar al suspender una cuenta, ni verificar en el canje que quien conecta
 * siga teniendo derecho a esa VM. El TTL corto era la unica defensa.
 */
const TTL_MS = 30_000
const tickets = new Map()

function issue (vmId, kind, userId) {
  const ticket = crypto.randomBytes(24).toString('base64url')
  tickets.set(ticket, { vmId, kind, userId, expiresAt: Date.now() + TTL_MS })
  return ticket
}

/** Devuelve el claim y lo invalida, o `null` si no existe/vencio. */
function consume (ticket) {
  if (!ticket) return null
  const claim = tickets.get(ticket)
  if (!claim) return null
  tickets.delete(ticket)
  if (Date.now() > claim.expiresAt) return null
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

module.exports = { issue, consume, revokeForUser }
