'use strict'

const db = require('../db/knex')
const { ApiError } = require('../utils/errors')
const { hasPermission } = require('../middleware/auth')

/**
 * Reglas de los tickets de soporte.
 *
 * Lo que vive acá es lo que NO puede estar duplicado en la ruta: las
 * transiciones de estado y la lectura de mensajes. Todo lo demas es CRUD y vive
 * en `routes/support.js`.
 */

const ESTADOS = ['open', 'answered', 'closed']

/**
 * Estado siguiente segun quien escribio. Funcion PURA, para poder probar la
 * tabla entera sin base de datos.
 *
 *   - El equipo responde  -> `answered` (sale de la cola de pendientes)
 *   - El usuario escribe  -> `open`     (vuelve a la cola)
 *   - Cualquiera sobre un `closed` -> se reabre
 *
 * **El usuario nunca produce `answered`.** Si pudiera, se sacaria su propio
 * ticket de la cola del equipo escribiendo cualquier cosa, y nadie lo volveria a
 * mirar.
 */
function nextStatus (actual, authorRole) {
  if (authorRole === 'staff') return 'answered'
  return 'open'
}

/**
 * Quien puede ver o tocar un ticket.
 *
 * Calcado de `assertAccess` de `routes/vpn.js`: el permiso `.all` alcanza para
 * cualquiera, el `.own` solo sobre uno propio.
 */
function assertAccess (user, ticket, ownPerm, allPerm) {
  if (hasPermission(user, allPerm)) return
  if (hasPermission(user, ownPerm) && ticket.user_id === user.id) return
  throw ApiError.forbidden(`Se requiere el permiso "${allPerm}", o "${ownPerm}" sobre un ticket propio`)
}

/** El que atiende, no el que consulta. */
function esStaff (user) {
  return hasPermission(user, 'support.manage')
}

/**
 * **La UNICA funcion que lee mensajes de un ticket en todo el codigo.**
 *
 * No es una preferencia de estilo: `internal_note` es la fuga mas facil de esta
 * funcionalidad. Un `where` olvidado en una segunda consulta -- una pantalla
 * nueva, un endpoint de exportacion, un contador-- le muestra al cliente la
 * discusion interna del equipo sobre su propio caso. Con una sola puerta, el
 * filtro no se puede olvidar en la segunda.
 */
async function listMessages (ticketId, viewer, trx = db) {
  const query = trx('support_ticket_messages')
    .leftJoin('users', 'users.id', 'support_ticket_messages.author_user_id')
    .where('support_ticket_messages.ticket_id', ticketId)
    .select(
      'support_ticket_messages.id',
      'support_ticket_messages.body',
      'support_ticket_messages.author_role',
      'support_ticket_messages.author_user_id',
      'support_ticket_messages.internal_note',
      'support_ticket_messages.created_at',
      'users.full_name as author_name',
      'users.avatar_key as author_avatar_key'
    )
    .orderBy('support_ticket_messages.id')

  if (!esStaff(viewer)) query.where('support_ticket_messages.internal_note', false)

  const mensajes = await query
  if (!mensajes.length) return []

  // Los adjuntos, SIN la columna `content`: un `select('*')` acá traeria todos
  // los blobs del hilo a memoria para mostrar una lista de nombres.
  const adjuntos = await trx('support_ticket_attachments')
    .whereIn('message_id', mensajes.map((m) => m.id))
    .select('id', 'message_id', 'filename', 'mime_type', 'byte_size')

  const porMensaje = new Map()
  for (const a of adjuntos) {
    if (!porMensaje.has(a.message_id)) porMensaje.set(a.message_id, [])
    porMensaje.get(a.message_id).push({ ...a, byte_size: Number(a.byte_size) })
  }

  return mensajes.map((m) => ({
    ...m,
    internal_note: Boolean(m.internal_note),
    attachments: porMensaje.get(m.id) || []
  }))
}

/**
 * Valida que una VM se pueda asociar a un ticket.
 *
 * Se compara contra el dueño DEL TICKET y no contra `req.user`, porque un
 * administrador con `support.manage` puede estar editando un ticket ajeno.
 *
 * El mensaje es el mismo para "no existe" y "no es tuya", igual que en
 * `setVmsDeLaRed`: distinguirlos convierte el endpoint en una forma de averiguar
 * que IDs de VM existen y de quien son.
 */
async function assertVmDelUsuario (vmId, ownerUserId, trx = db) {
  if (vmId === null || vmId === undefined) return null
  const vm = await trx('vms').where({ id: vmId, owner_user_id: ownerUserId }).select('id', 'name').first()
  if (!vm) throw ApiError.badRequest('Esa máquina no existe o no es tuya')
  return vm
}

/** Aplica el estado nuevo y adelanta el reloj de actividad de la bandeja. */
async function tocarTicket (ticketId, authorRole, trx) {
  const ticket = await trx('support_tickets').where({ id: ticketId }).first()
  const status = nextStatus(ticket.status, authorRole)
  await trx('support_tickets').where({ id: ticketId }).update({
    status,
    // Reabrir limpia la fecha de cierre: si quedara, la pantalla mostraria un
    // ticket abierto con fecha de cerrado.
    closed_at: status === 'closed' ? ticket.closed_at : null,
    last_message_at: trx.fn.now(),
    updated_at: trx.fn.now()
  })
  return status
}

module.exports = {
  ESTADOS,
  nextStatus,
  assertAccess,
  esStaff,
  listMessages,
  assertVmDelUsuario,
  tocarTicket
}
