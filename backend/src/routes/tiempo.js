'use strict'

const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const audit = require('../middleware/audit')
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

router.get('/saldo', asyncHandler(async (req, res) => {
  const u = await db('users').where({ id: req.user.id }).first()
  return ok(res, {
    minutos: Math.floor(Number(u.minutos)),
    minutos_exactos: Number(u.minutos),
  })
}))

module.exports = router
