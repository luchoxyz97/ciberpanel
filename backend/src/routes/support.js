'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const audit = require('../middleware/audit')
const mailQueue = require('../services/mailQueue')
const supportTickets = require('../services/supportTickets')
const attachments = require('../services/supportAttachments')
const { authenticate, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema } = require('../utils/schemas')

/**
 * Tickets de soporte.
 *
 * **No hay DELETE**, ni de tickets ni de mensajes. Es un registro de una
 * conversacion con un cliente: borrarlo destruye la unica evidencia de lo que se
 * dijo, que es justo lo que hace falta cuando hay una disputa. Cerrar un ticket
 * lo saca de la bandeja; eso alcanza.
 *
 * Lo que se audita NO incluye el cuerpo de los mensajes. La gente pega
 * contrasenas y datos de tarjeta en los pedidos de soporte, y `audit_log` lo lee
 * cualquiera con `audit.read` -- o sea, todos los administradores.
 */

const router = express.Router()
router.use(authenticate)

const VER = ['support.read.own', 'support.read.all']
const ESCRIBIR = ['support.write.own', 'support.manage']

const adjuntoSchema = z.object({
  filename: z.string().max(200).optional(),
  data_url: z.string().min(30)
})

const createSchema = z.object({
  subject: z.string().trim().min(3, 'Contanos en pocas palabras de qué se trata').max(160),
  body: z.string().trim().min(10, 'Contanos un poco más para poder ayudarte').max(20_000),
  category: z.enum(['general', 'billing', 'network', 'vm', 'abuse', 'other']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  vm_id: z.union([z.literal(null), z.coerce.number().int().positive()]).optional(),
  attachments: z.array(adjuntoSchema).max(attachments.MAX_ADJUNTOS).optional()
})

const messageSchema = z.object({
  body: z.string().trim().min(1, 'El mensaje no puede estar vacío').max(20_000),
  internal_note: z.boolean().optional(),
  attachments: z.array(adjuntoSchema).max(attachments.MAX_ADJUNTOS).optional()
})

const patchSchema = z.object({
  status: z.enum(['open', 'answered', 'closed']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  category: z.enum(['general', 'billing', 'network', 'vm', 'abuse', 'other']).optional(),
  assigned_admin_id: z.union([z.literal(null), z.coerce.number().int().positive()]).optional()
}).refine((v) => Object.keys(v).length > 0, { message: 'No hay nada que cambiar' })

const listQuerySchema = z.object({
  status: z.enum(['open', 'answered', 'closed']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']).optional(),
  category: z.enum(['general', 'billing', 'network', 'vm', 'abuse', 'other']).optional(),
  q: z.string().trim().max(160).optional(),
  user_id: z.coerce.number().int().positive().optional(),
  assigned_to: z.coerce.number().int().positive().optional()
}).merge(paginationSchema)

async function loadTicket (id) {
  const row = await db('support_tickets').where({ id }).first()
  if (!row) throw ApiError.notFoundKey('errors.support.notFound', { id })
  return row
}

function shape (row) {
  return {
    ...row,
    vm_id: row.vm_id === null ? null : Number(row.vm_id)
  }
}

/** URL del ticket en el panel, para los correos. */
function urlTicket (id) {
  return `${config.mail.panelPublicUrl || ''}/soporte/${id}`
}

/** Un extracto corto para el cuerpo del aviso, sin volcar el mensaje entero. */
function extracto (texto) {
  const limpio = String(texto || '').replace(/\s+/g, ' ').trim()
  return limpio.length > 300 ? `${limpio.slice(0, 300)}…` : limpio
}

async function guardarAdjuntos (messageId, ticketId, lista, trx) {
  if (!lista.length) return
  await trx('support_ticket_attachments').insert(lista.map((a) => ({
    message_id: messageId,
    ticket_id: ticketId,
    filename: a.filename,
    mime_type: a.mime,
    byte_size: a.buffer.length,
    sha256: a.sha256,
    content: a.buffer
  })))
}

// --- Listado ----------------------------------------------------------------

router.get('/tickets', authorizeAny(...VER), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  // Express 5: `req.query` es getter de solo lectura, asi que `validate` deja lo
  // parseado en `req.validatedQuery`.
  const q = req.validatedQuery
  const { page, limit, offset } = pagination(q)
  const puedeVerTodo = hasPermission(req.user, 'support.read.all')

  const base = db('support_tickets')
    .leftJoin('users', 'users.id', 'support_tickets.user_id')
    .modify((qb) => {
      if (!puedeVerTodo) qb.where('support_tickets.user_id', req.user.id)
      // Los filtros por dueño y por asignado solo tienen sentido -- y solo se
      // aceptan-- para quien ve todo.
      if (puedeVerTodo && q.user_id) qb.where('support_tickets.user_id', q.user_id)
      if (puedeVerTodo && q.assigned_to) qb.where('support_tickets.assigned_admin_id', q.assigned_to)
      if (q.status) qb.where('support_tickets.status', q.status)
      if (q.priority) qb.where('support_tickets.priority', q.priority)
      if (q.category) qb.where('support_tickets.category', q.category)
      if (q.q) qb.where('support_tickets.subject', 'like', `%${q.q}%`)
    })

  const [{ total }] = await base.clone().clearSelect().clearOrder().count({ total: 'support_tickets.id' })

  const rows = await base
    .select(
      'support_tickets.*',
      'users.email as user_email',
      'users.full_name as user_name',
      'users.avatar_key as user_avatar_key'
    )
    // Por actividad y no por id: lo que importa en una bandeja es que se movio
    // recien, no que se creo primero.
    .orderBy('support_tickets.last_message_at', 'desc')
    .limit(limit).offset(offset)

  return ok(res, rows.map(shape), pageMeta({ page, limit }, Number(total)))
}))

// --- Alta -------------------------------------------------------------------

router.post('/tickets', authorizeAny(...ESCRIBIR), validate(createSchema), asyncHandler(async (req, res) => {
  // Se decodifica ANTES de abrir la transaccion: si un adjunto es invalido, el
  // rechazo no deja una transaccion abierta de gusto.
  const adjuntos = attachments.parseTanda(req.body.attachments)
  const vm = await supportTickets.assertVmDelUsuario(req.body.vm_id ?? null, req.user.id)

  let ticketId
  await db.transaction(async (trx) => {
    ;[ticketId] = await trx('support_tickets').insert({
      user_id: req.user.id,
      vm_id: vm ? vm.id : null,
      // Copia del nombre: la VM se puede borrar y el hilo tiene que seguir
      // diciendo de que maquina se hablaba.
      vm_name_snapshot: vm ? vm.name : null,
      subject: req.body.subject,
      category: req.body.category || 'general',
      priority: req.body.priority || 'normal',
      status: 'open',
      last_message_at: trx.fn.now()
    })

    const [messageId] = await trx('support_ticket_messages').insert({
      ticket_id: ticketId,
      author_user_id: req.user.id,
      author_role: 'user',
      body: req.body.body,
      internal_note: false
    })

    await guardarAdjuntos(messageId, ticketId, adjuntos, trx)
  })

  await avisarNuevo(ticketId, req)

  await audit.record(req, {
    action: 'support.ticket.create',
    targetType: 'support_ticket',
    targetId: ticketId,
    // Sin el cuerpo: ver el encabezado del archivo.
    details: { category: req.body.category || 'general', priority: req.body.priority || 'normal', adjuntos: adjuntos.length }
  })

  return created(res, shape(await loadTicket(ticketId)))
}))

/**
 * Avisa al soporte. Si no hay `support_email` cargado NO se inventa un
 * destinatario: se registra una vez y se sigue. Mandarselo al primer superadmin
 * que aparezca seria adivinar a quien le corresponde.
 */
async function avisarNuevo (ticketId, req) {
  const settings = await db('app_settings').where({ id: 1 }).first()
  if (!settings || !settings.support_email) {
    console.warn(`[support] ticket #${ticketId} sin aviso: falta el correo de soporte en los ajustes`)
    return
  }
  const ticket = await loadTicket(ticketId)
  const mensaje = await db('support_ticket_messages').where({ ticket_id: ticketId }).orderBy('id').first()

  await mailQueue.enqueue({
    userId: null,
    to: settings.support_email,
    templateKey: 'ticket.new',
    locale: 'es',
    variables: {
      ticket_id: String(ticketId),
      ticket_subject: ticket.subject,
      ticket_excerpt: extracto(mensaje ? mensaje.body : ''),
      ticket_url: urlTicket(ticketId),
      user_email: req.user.email,
      priority: ticket.priority,
      category: ticket.category
    }
  })
}

// --- Detalle ----------------------------------------------------------------

router.get('/tickets/:id', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const ticket = await loadTicket(Number(req.params.id))
  supportTickets.assertAccess(req.user, ticket, 'support.read.own', 'support.read.all')

  const dueño = await db('users').where({ id: ticket.user_id })
    .select('email', 'full_name', 'avatar_key').first()

  return ok(res, {
    ...shape(ticket),
    user_email: dueño ? dueño.email : null,
    user_name: dueño ? dueño.full_name : null,
    user_avatar_key: dueño ? dueño.avatar_key : null,
    // Por la unica funcion que lee mensajes: aplica el filtro de notas internas
    // segun quien mira.
    messages: await supportTickets.listMessages(ticket.id, req.user)
  })
}))

// --- Respuestas -------------------------------------------------------------

router.post('/tickets/:id/messages', authorizeAny(...ESCRIBIR), validate(messageSchema), asyncHandler(async (req, res) => {
  const ticket = await loadTicket(Number(req.params.id))
  supportTickets.assertAccess(req.user, ticket, 'support.write.own', 'support.manage')

  const esStaff = supportTickets.esStaff(req.user)
  // Una nota interna escrita por el cliente no tendria sentido, y aceptar el
  // campo sin mirar el permiso significaria que cualquiera puede marcar sus
  // mensajes como invisibles para el equipo.
  const notaInterna = Boolean(req.body.internal_note) && esStaff

  const adjuntos = attachments.parseTanda(req.body.attachments)

  let messageId
  let estadoNuevo
  await db.transaction(async (trx) => {
    ;[messageId] = await trx('support_ticket_messages').insert({
      ticket_id: ticket.id,
      author_user_id: req.user.id,
      author_role: esStaff ? 'staff' : 'user',
      body: req.body.body,
      internal_note: notaInterna
    })

    await guardarAdjuntos(messageId, ticket.id, adjuntos, trx)

    // Una nota interna NO mueve el estado: es una anotacion del equipo, no una
    // respuesta al cliente. Si lo moviera, escribir una nota sacaria el ticket
    // de la cola de pendientes sin que el cliente haya recibido nada.
    estadoNuevo = notaInterna
      ? ticket.status
      : await supportTickets.tocarTicket(ticket.id, esStaff ? 'staff' : 'user', trx)

    if (notaInterna) {
      await trx('support_tickets').where({ id: ticket.id }).update({ updated_at: trx.fn.now() })
    }
  })

  if (!notaInterna) await avisarRespuesta(ticket, req, esStaff)

  await audit.record(req, {
    action: 'support.ticket.reply',
    targetType: 'support_ticket',
    targetId: ticket.id,
    details: { internal_note: notaInterna, status: estadoNuevo, adjuntos: adjuntos.length }
  })

  return created(res, { id: messageId, status: estadoNuevo })
}))

/** El equipo responde -> le avisa al dueño. El dueño responde -> al soporte. */
async function avisarRespuesta (ticket, req, esStaff) {
  const mensaje = await db('support_ticket_messages')
    .where({ ticket_id: ticket.id }).orderBy('id', 'desc').first()

  if (esStaff) {
    const dueño = await db('users').where({ id: ticket.user_id }).first()
    if (!dueño) return
    await mailQueue.enqueue({
      userId: dueño.id,
      to: dueño.email,
      templateKey: 'ticket.reply',
      locale: dueño.locale || 'es',
      variables: {
        full_name: dueño.full_name,
        ticket_id: String(ticket.id),
        ticket_subject: ticket.subject,
        ticket_excerpt: extracto(mensaje.body),
        ticket_url: urlTicket(ticket.id),
        author: 'Soporte'
      }
    })
    return
  }

  const settings = await db('app_settings').where({ id: 1 }).first()
  if (!settings || !settings.support_email) return
  await mailQueue.enqueue({
    userId: null,
    to: settings.support_email,
    templateKey: 'ticket.reply',
    locale: 'es',
    variables: {
      full_name: 'Soporte',
      ticket_id: String(ticket.id),
      ticket_subject: ticket.subject,
      ticket_excerpt: extracto(mensaje.body),
      ticket_url: urlTicket(ticket.id),
      author: req.user.email
    }
  })
}

// --- Estado y asignacion ----------------------------------------------------

router.patch('/tickets/:id', authorizeAny(...ESCRIBIR), validate(patchSchema), asyncHandler(async (req, res) => {
  const ticket = await loadTicket(Number(req.params.id))
  supportTickets.assertAccess(req.user, ticket, 'support.write.own', 'support.manage')

  const esStaff = supportTickets.esStaff(req.user)
  const patch = {}

  if (req.body.status !== undefined) {
    // El dueño solo puede CERRAR. Si pudiera poner `answered` se sacaria su
    // propio ticket de la cola del equipo y nadie lo volveria a mirar.
    if (!esStaff && req.body.status !== 'closed') {
      throw ApiError.forbiddenKey('errors.support.onlyClose')
    }
    patch.status = req.body.status
    patch.closed_at = req.body.status === 'closed' ? db.fn.now() : null
  }

  // Prioridad y categoria las fija el usuario AL CREAR y despues solo las cambia
  // el equipo: sin esto, todo termina en `urgent` y la prioridad deja de
  // ordenar nada.
  for (const campo of ['priority', 'category', 'assigned_admin_id']) {
    if (req.body[campo] === undefined) continue
    if (!esStaff) throw ApiError.forbiddenKey('errors.support.staffOnly', { campo })
    patch[campo] = req.body[campo]
  }

  patch.updated_at = db.fn.now()
  await db('support_tickets').where({ id: ticket.id }).update(patch)

  await audit.record(req, {
    action: 'support.ticket.update',
    targetType: 'support_ticket',
    targetId: ticket.id,
    details: req.body
  })

  return ok(res, shape(await loadTicket(ticket.id)))
}))

// --- Adjuntos ---------------------------------------------------------------

/**
 * Devuelve el archivo. Autenticado y con DOS comprobaciones, no una.
 *
 * La segunda es la que importa: la fila del adjunto tiene que pertenecer al
 * ticket del path. Sin ella, alcanza con pedir el adjunto de OTRO ticket a
 * traves de un ticket propio -- el control de acceso miraria el ticket que uno
 * tiene derecho a ver y entregaria el archivo que no. Es un IDOR de manual.
 */
router.get('/tickets/:id/attachments/:attId', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const ticket = await loadTicket(Number(req.params.id))
  supportTickets.assertAccess(req.user, ticket, 'support.read.own', 'support.read.all')

  const fila = await db('support_ticket_attachments').where({ id: Number(req.params.attId) }).first()
  // Mismo 404 para "no existe" y "es de otro ticket": distinguirlos permitiria
  // sondear que ids de adjunto existen.
  if (!fila || Number(fila.ticket_id) !== ticket.id) throw ApiError.notFoundKey('errors.support.attachmentNotFound')

  // Un adjunto puede venir de una nota interna, que el cliente no debe ver ni
  // siquiera bajando el archivo directo.
  if (!supportTickets.esStaff(req.user)) {
    const mensaje = await db('support_ticket_messages').where({ id: fila.message_id }).select('internal_note').first()
    if (mensaje && mensaje.internal_note) throw ApiError.notFoundKey('errors.support.attachmentNotFound')
  }

  res.set('Content-Type', attachments.mimeParaServir(fila.mime_type))
  // `attachment` y NO `inline`: el navegador no lo abre como documento en el
  // origen de la API. El panel igual lo previsualiza, bajandolo a un blob por
  // fetch autenticado -- para eso no hace falta que el servidor lo sirva inline.
  res.set('Content-Disposition', `attachment; filename="${fila.filename.replace(/"/g, '')}"`)
  res.set('X-Content-Type-Options', 'nosniff')
  // Aunque el tipo sea una imagen: si algun dia una fila quedara con contenido
  // que el navegador interprete, esto le saca todo permiso.
  res.set('Content-Security-Policy', "default-src 'none'; sandbox")
  // Privado y sin cache: son datos de una conversacion de soporte, y la URL no
  // lleva ninguna clave opaca que la proteja como si hace la foto de perfil.
  res.set('Cache-Control', 'private, no-store')

  return res.send(fila.content)
}))

module.exports = router
