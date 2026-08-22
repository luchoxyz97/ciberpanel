'use strict'

const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const audit = require('../middleware/audit')
const codigos = require('../services/codigosDeTiempo')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { nonEmptyPatch } = require('../utils/schemas')
const { ok, created, asyncHandler } = require('../utils/http')
const { ApiError } = require('../utils/errors')

/**
 * Los bloques de tiempo que se venden, y el saldo del que mira.
 *
 * El saldo se devuelve **en minutos y ya redondeado a la baja**: "tenés 47
 * minutos" es lo que el cliente entiende, y `46.8333` en pantalla no le agrega
 * informacion a nadie. A la baja y no al mas cercano porque prometer de menos y
 * cumplir es mejor que al reves.
 */

const router = express.Router()
router.use(authenticate)

router.get('/bloques', asyncHandler(async (_req, res) => {
  const bloques = await db('bloques_de_tiempo').where({ enabled: true }).orderBy('sort_order')
  return ok(res, bloques.map((b) => ({
    id: b.id,
    nombre: b.nombre,
    minutos: b.minutos,
    precio: Number(b.precio),
    // El precio por minuto lo calcula la pantalla a partir de estos dos, y no se
    // guarda: una tercera columna derivada de las otras dos es una que se
    // desincroniza el dia que alguien cambia el precio y se olvida.
    por_minuto: Number((Number(b.precio) / b.minutos).toFixed(2))
  })))
}))

/**
 * El ABM de los paquetes, que es donde se calibra el negocio.
 *
 * ------------------------------------------------------------------------
 * POR QUE ACA Y NO EN UNA PANTALLA DE "PLANES"
 * ------------------------------------------------------------------------
 *
 * El panel de hosting tenia una tabla `plans` con su ABM: vCPU, RAM, disco y un
 * precio por hora. En el ciber eso no aplica --- el tamaño de una sesion lo fija
 * su clase de servicio, no un catalogo --- pero SI hace falta poder tocar lo que
 * se vende. Asi que el catalogo se fue y quedo esto: nombre, minutos y precio.
 * Tres columnas en vez de doce, y vive en Ajustes, al lado de los topes.
 *
 * `settings.manage` y no un permiso de facturacion: cambiar cuanto sale una hora
 * es una decision de quien administra el negocio.
 *
 * ------------------------------------------------------------------------
 * NADA SE BORRA DE VERDAD
 * ------------------------------------------------------------------------
 *
 * Un bloque no se elimina: se apaga con `enabled`. `payments.bloque_id` apunta a
 * el, y borrar la fila dejaria pagos historicos sin poder decir que se vendio.
 * Apagado desaparece del catalogo del cliente --- que es todo lo que se pretende
 * al "borrarlo" --- y el historial sigue siendo legible.
 */
const bloqueSchema = z.object({
  nombre: z.string().min(1).max(64),
  minutos: z.coerce.number().int().min(1).max(100000),
  // Con dos decimales: es plata. `min(0)` y no `min(1)` porque un bloque de
  // regalo a precio cero es un caso legitimo --- una promocion, una compensacion.
  precio: z.coerce.number().min(0).max(100000000),
  enabled: z.boolean().optional(),
  sort_order: z.coerce.number().int().min(0).max(999).optional()
})

/** El catalogo COMPLETO, apagados incluidos. Solo para quien administra. */
router.get('/bloques/todos', authorize('settings.manage'), asyncHandler(async (_req, res) => {
  const bloques = await db('bloques_de_tiempo').orderBy('sort_order').orderBy('id')
  return ok(res, bloques.map((b) => ({
    id: b.id,
    nombre: b.nombre,
    minutos: b.minutos,
    precio: Number(b.precio),
    enabled: Boolean(b.enabled),
    sort_order: b.sort_order
  })))
}))

router.post('/bloques', authorize('settings.manage'), validate(bloqueSchema), asyncHandler(async (req, res) => {
  const [id] = await db('bloques_de_tiempo').insert({ ...req.body, enabled: req.body.enabled !== false })
  await audit.record(req, { action: 'bloque.create', targetType: 'bloque', targetId: id, details: req.body })
  const fila = await db('bloques_de_tiempo').where({ id }).first()
  return created(res, { ...fila, precio: Number(fila.precio), enabled: Boolean(fila.enabled) })
}))

router.patch('/bloques/:id', authorize('settings.manage'), validate(nonEmptyPatch(bloqueSchema.partial())), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const antes = await db('bloques_de_tiempo').where({ id }).first()
  if (!antes) throw ApiError.notFound(`No existe el bloque ${id}`)

  await db('bloques_de_tiempo').where({ id }).update({ ...req.body, updated_at: db.fn.now() })
  // El antes y el despues, los dos: cambiar un precio tiene consecuencia
  // economica, y "quedo en $1500" sin el "estaba en $900" no se puede revisar.
  await audit.record(req, {
    action: 'bloque.update',
    targetType: 'bloque',
    targetId: id,
    details: { antes: { nombre: antes.nombre, minutos: antes.minutos, precio: Number(antes.precio), enabled: Boolean(antes.enabled) }, cambios: req.body }
  })

  const fila = await db('bloques_de_tiempo').where({ id }).first()
  return ok(res, { ...fila, precio: Number(fila.precio), enabled: Boolean(fila.enabled) })
}))

/* --- Codigos de tiempo --------------------------------------------------- */

/**
 * Canjear un codigo. Lo puede hacer cualquiera, para si mismo.
 *
 * Sin permiso especial y sin `authorize`: es la operacion de un cliente sobre su
 * propia cuenta, como comprar. El `userId` sale del token y NUNCA del body ---
 * aceptarlo del cliente seria dejar acreditar minutos en la cuenta de otro.
 *
 * Con captcha: un codigo es adivinable a fuerza de intentos, y ocho caracteres
 * de un alfabeto de 31 aguantan mientras nadie pueda probar mil por segundo. El
 * limite por IP de `app.js` es la otra mitad.
 */
router.post('/codigos/canjear', validate(z.object({
  codigo: z.string().min(1).max(32)
})), asyncHandler(async (req, res) => {
  const r = await codigos.canjear(req.user.id, req.body.codigo)
  await audit.record(req, {
    action: 'codigo.canje',
    targetType: 'user',
    targetId: req.user.id,
    details: { codigo: r.codigo, minutos: r.minutos_acreditados }
  })
  return ok(res, r)
}))

/** El catalogo, para administracion. Trae los usos contados y el estado resuelto. */
router.get('/codigos', authorize('settings.manage'), asyncHandler(async (_req, res) => {
  return ok(res, await codigos.listar())
}))

/** Uno nuevo. Sin `codigo` en el body, se sugiere uno tipeable. */
router.post('/codigos', authorize('settings.manage'), validate(z.object({
  codigo: z.string().min(3).max(32).optional(),
  minutos: z.coerce.number().int().min(1).max(100000),
  descripcion: z.string().max(255).optional(),
  max_usos: z.coerce.number().int().min(0).max(1000000).optional(),
  max_usos_por_cuenta: z.coerce.number().int().min(0).max(1000).optional(),
  vence_at: z.string().datetime({ offset: true }).nullable().optional()
})), asyncHandler(async (req, res) => {
  const texto = codigos.normalizar(req.body.codigo || codigos.sugerir())
  const fila = {
    codigo: texto,
    minutos: req.body.minutos,
    descripcion: req.body.descripcion || null,
    max_usos: req.body.max_usos ?? 0,
    max_usos_por_cuenta: req.body.max_usos_por_cuenta ?? 1,
    vence_at: req.body.vence_at ? new Date(req.body.vence_at) : null
  }
  const existe = await db('codigos_de_tiempo').where({ codigo: texto }).first()
  if (existe) throw ApiError.conflict(`Ya existe el código "${texto}"`)

  const [id] = await db('codigos_de_tiempo').insert(fila)
  await audit.record(req, { action: 'codigo.create', targetType: 'codigo', targetId: id, details: fila })
  return created(res, (await codigos.listar()).find((c) => c.id === id))
}))

/**
 * Editar uno. **El texto no se cambia**: puede estar impreso en un volante, y
 * cambiarlo dejaria de funcionar sin que nadie lo sepa. Para eso, se crea otro y
 * se apaga este.
 */
router.patch('/codigos/:id', authorize('settings.manage'), validate(nonEmptyPatch(z.object({
  minutos: z.coerce.number().int().min(1).max(100000).optional(),
  descripcion: z.string().max(255).nullable().optional(),
  max_usos: z.coerce.number().int().min(0).max(1000000).optional(),
  max_usos_por_cuenta: z.coerce.number().int().min(0).max(1000).optional(),
  vence_at: z.string().datetime({ offset: true }).nullable().optional(),
  enabled: z.boolean().optional()
}))), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const antes = await db('codigos_de_tiempo').where({ id }).first()
  if (!antes) throw ApiError.notFound(`No existe el código ${id}`)

  const cambios = { ...req.body, updated_at: db.fn.now() }
  if (req.body.vence_at !== undefined) {
    cambios.vence_at = req.body.vence_at ? new Date(req.body.vence_at) : null
  }
  await db('codigos_de_tiempo').where({ id }).update(cambios)
  await audit.record(req, {
    action: 'codigo.update',
    targetType: 'codigo',
    targetId: id,
    details: { codigo: antes.codigo, antes: { minutos: antes.minutos, enabled: Boolean(antes.enabled) }, cambios: req.body }
  })
  return ok(res, (await codigos.listar()).find((c) => c.id === id))
}))

/** Quienes lo usaron. La contracara de "¿de dónde salieron estos minutos?". */
router.get('/codigos/:id/canjes', authorize('settings.manage'), asyncHandler(async (req, res) => {
  const filas = await db('canjes_de_codigo')
    .leftJoin('users', 'users.id', 'canjes_de_codigo.user_id')
    .where('canjes_de_codigo.codigo_id', Number(req.params.id))
    .orderBy('canjes_de_codigo.id', 'desc')
    .select('canjes_de_codigo.id', 'canjes_de_codigo.minutos', 'canjes_de_codigo.created_at',
      'users.email', 'canjes_de_codigo.codigo_texto')
  return ok(res, filas)
}))

router.get('/saldo', asyncHandler(async (req, res) => {
  const u = await db('users').where({ id: req.user.id }).first()
  return ok(res, {
    minutos: Math.floor(Number(u.minutos)),
    minutos_exactos: Number(u.minutos),
  })
}))

module.exports = router
