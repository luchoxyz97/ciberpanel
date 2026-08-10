'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const audit = require('../middleware/audit')
const promoCodes = require('../services/promoCodes')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler } = require('../utils/http')
const { nonEmptyPatch } = require('../utils/schemas')

/**
 * ABM de codigos promocionales.
 *
 * Todo bajo `billing.manage`, el mismo permiso que ya gobierna los precios y las
 * recargas de saldo: crear un codigo ES acreditar saldo, solo que diferido y en
 * lote. Darle a esto un permiso propio sugeriria que es una atribucion menor.
 *
 * El ABM es lo unico bajo `billing.manage`. El CANJE es del usuario y vive en
 * `POST /redeem`, mas abajo, con su propio permiso.
 *
 * A proposito NO hay ningun endpoint publico de "verificar codigo": seria un
 * oraculo comodo para descubrir codigos a ciegas. El canje exige sesion, cuesta
 * pasar el rate limit y quema el codigo si acierta, que es una economia bien
 * distinta a la de un validador anonimo.
 */

const router = express.Router()
router.use(authenticate)

const codeSchema = z.string().trim().min(3).max(32)
  // Se restringe el alfabeto para que el codigo se pueda dictar y copiar a mano:
  // sin esto entra cualquier cosa, incluidos espacios y acentos, y despues no
  // hay forma de que el usuario lo tipee igual.
  .regex(/^[A-Za-z0-9._-]+$/, 'Solo letras, números, punto, guion y guion bajo')

/**
 * Canjear un codigo desde la cuenta.
 *
 * Es el camino por el que una recarga puede salir gratis, y por eso vive aca y
 * no en `/payments`: no depende de que haya pasarela configurada. El panel lo
 * muestra siempre.
 */
router.post('/redeem',
  authorize('promo.redeem'),
  validate(z.object({ code: codeSchema })),
  asyncHandler(async (req, res) => {
    const r = await promoCodes.canjearAhora(req.user.id, req.body.code)
    await audit.record(req, {
      action: 'promo.redeem',
      targetType: 'promo_code',
      details: { code: r.code, credits: r.credits }
    })
    return ok(res, { code: r.code, credits: r.credits })
  }))

/**
 * Un tope de uso: el global (`max_uses`) o el de por cuenta
 * (`max_uses_per_user`).
 *
 * `null` explicito = sin limite. Es la unica forma de poder SACAR un tope que ya
 * estaba puesto: con `.optional()` a secas, omitirlo significaria "no lo cambies"
 * y el tope quedaria para siempre.
 *
 * **El 0 tambien significa sin limite**, y se normaliza a `null` antes de
 * guardar. Aceptar los dos en el borde es comodidad para quien completa el
 * formulario; guardar uno solo es lo que impide que cada consulta tenga que
 * acordarse de dos valores magicos -- y la clausula que se olvide de uno reparte
 * saldo de mas sin fallar. Ver la decision 4 de `20260808000007_promo_codes`.
 *
 * Antes era `.positive()`, asi que escribir 0 daba un 400 sin explicacion util
 * -- y el formulario lo mandaba, porque `'0'` es truthy en JavaScript.
 */
const topeSchema = z.union([
  z.literal(null),
  z.coerce.number().int().min(0)
]).transform((v) => (v === 0 ? null : v))

const createSchema = z.object({
  code: codeSchema,
  credits: z.coerce.number().positive('Los créditos tienen que ser mayores a cero'),
  description: z.string().trim().max(255).optional(),
  enabled: z.boolean().optional(),
  max_uses: topeSchema.optional(),
  max_uses_per_user: topeSchema.optional(),
  expires_at: z.union([z.literal(null), z.coerce.date()]).optional()
})

const patchSchema = nonEmptyPatch(z.object({
  credits: z.coerce.number().positive().optional(),
  description: z.union([z.literal('').transform(() => null), z.literal(null), z.string().trim().max(255)]).optional(),
  enabled: z.boolean().optional(),
  max_uses: topeSchema.optional(),
  max_uses_per_user: topeSchema.optional(),
  expires_at: z.union([z.literal(null), z.coerce.date()]).optional()
}))

function shape (row) {
  return {
    ...row,
    credits: Number(row.credits),
    enabled: Boolean(row.enabled),
    max_uses: row.max_uses === null ? null : Number(row.max_uses),
    max_uses_per_user: row.max_uses_per_user == null ? null : Number(row.max_uses_per_user),
    uses_count: Number(row.uses_count),
    // Lo que de verdad le importa a quien mira la lista: si todavia sirve. Es
    // derivado y no una columna para que no pueda quedar desincronizado.
    agotado: row.max_uses !== null && Number(row.uses_count) >= Number(row.max_uses)
  }
}

router.get('/', authorize('billing.manage'), asyncHandler(async (req, res) => {
  const rows = await db('promo_codes').orderBy('id', 'desc')
  return ok(res, rows.map(shape))
}))

/** Un codigo sugerido para el formulario de alta. No reserva nada. */
router.get('/suggest', authorize('billing.manage'), asyncHandler(async (req, res) => {
  return ok(res, { code: promoCodes.sugerirCodigo() })
}))

router.post('/', authorize('billing.manage'), validate(createSchema), asyncHandler(async (req, res) => {
  const code = promoCodes.normalizar(req.body.code)
  const dup = await db('promo_codes').where({ code }).first()
  if (dup) throw ApiError.conflict(`Ya existe un código promocional "${code}"`)

  const [id] = await db('promo_codes').insert({
    code,
    credits: req.body.credits,
    description: req.body.description || null,
    enabled: req.body.enabled ?? true,
    max_uses: req.body.max_uses ?? null,
    // 1 y no `null` cuando no lo mandan: crear un codigo sin tocar el campo tiene
    // que comportarse como se comportaba todo antes de que el campo existiera.
    max_uses_per_user: req.body.max_uses_per_user === undefined ? 1 : req.body.max_uses_per_user,
    expires_at: req.body.expires_at ?? null,
    created_by_user_id: req.user.id
  })

  await audit.record(req, { action: 'promo.create', targetType: 'promo_code', targetId: id, details: { code, credits: req.body.credits } })
  return created(res, shape(await db('promo_codes').where({ id }).first()))
}))

router.patch('/:id', authorize('billing.manage'), validate(patchSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const row = await db('promo_codes').where({ id }).first()
  if (!row) throw ApiError.notFound(`No existe el código promocional ${id}`)

  // El codigo en si no se edita: ya circula impreso o en una publicacion, y
  // cambiarlo dejaria muerto lo que la gente tiene anotado sin que nadie se
  // entere. Para cambiarlo se crea otro y se deshabilita este.
  await db('promo_codes').where({ id }).update({ ...req.body, updated_at: db.fn.now() })

  await audit.record(req, { action: 'promo.update', targetType: 'promo_code', targetId: id, details: req.body })
  return ok(res, shape(await db('promo_codes').where({ id }).first()))
}))

router.delete('/:id', authorize('billing.manage'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const row = await db('promo_codes').where({ id }).first()
  if (!row) throw ApiError.notFound(`No existe el código promocional ${id}`)

  // Los canjes NO se borran: la FK es SET NULL y cada uno guarda su `code_text`,
  // asi que el historial sobrevive y las recargas del libro mayor siguen
  // diciendo de que campaña salieron. Borrar el codigo lo saca de circulacion,
  // no reescribe el pasado.
  await db('promo_codes').where({ id }).del()

  const canjes = await db('promo_redemptions').where({ code_text: row.code }).count({ n: '*' }).first()
  await audit.record(req, { action: 'promo.delete', targetType: 'promo_code', targetId: id, details: { code: row.code, canjes: Number(canjes.n) } })
  return noContent(res)
}))

/** Quienes canjearon un codigo. Para medir una campaña. */
router.get('/:id/redemptions', authorize('billing.manage'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const rows = await db('promo_redemptions')
    .leftJoin('users', 'users.id', 'promo_redemptions.user_id')
    .where('promo_redemptions.promo_code_id', id)
    .select('promo_redemptions.id', 'promo_redemptions.code_text', 'promo_redemptions.credits',
      'promo_redemptions.created_at', 'users.email', 'users.full_name')
    .orderBy('promo_redemptions.id', 'desc')
  return ok(res, rows.map(r => ({ ...r, credits: Number(r.credits) })))
}))

module.exports = router
