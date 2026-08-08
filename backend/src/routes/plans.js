'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const billing = require('../services/billing')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ok, created, asyncHandler } = require('../utils/http')
const { ApiError } = require('../utils/errors')
const { HORAS_MES } = require('../utils/schemas')

/**
 * Catalogo de planes: la unidad que se cobra.
 *
 * Lo administra el personal (`plans.manage`, rol Administrador para arriba) y
 * lo lee cualquier usuario autenticado (`plans.read`), que sin el no podria
 * elegir uno al crear una VM.
 */

const router = express.Router()
router.use(authenticate)

const planSchema = z.object({
  name: z.string().min(2).max(64),
  description: z.string().max(255).nullish(),
  vcpus: z.coerce.number().int().min(1).max(64),
  memory_mb: z.coerce.number().int().min(256).max(1024 * 1024),
  disk_gb: z.coerce.number().int().min(1).max(10000),
  price_per_hour: z.coerce.number().min(0).max(10000),
  // Precio de la IP publica dedicada SOLO para este plan. `null` lo devuelve al
  // global de `billing_settings`, que no es lo mismo que 0 -- ver
  // billing.publicIpRate. Por eso `nullish` y no `optional`: mandar null tiene
  // que poder limpiar el override, y con `optional` seria indistinguible de no
  // mandar nada.
  price_per_public_ip_hour: z.coerce.number().min(0).max(10000).nullish(),
  enabled: z.boolean().optional(),
  sort_order: z.coerce.number().int().min(0).optional()
})


function serialize (row, settings) {
  const ownIpRate = row.price_per_public_ip_hour === null || row.price_per_public_ip_hour === undefined
    ? null
    : Number(row.price_per_public_ip_hour)
  const effectiveIpRate = billing.publicIpRate(row, settings)

  return {
    ...row,
    price_per_hour: Number(row.price_per_hour),
    // El precio por hora es la verdad, pero nadie razona en esa escala: el panel
    // muestra el mensual y con 730 h (365*24/12) da el promedio real, no los
    // 720 de un mes de 30 dias.
    price_per_month: Number(row.price_per_hour) * HORAS_MES,
    // `null` = el plan no fija precio de IP y sigue al global. Se manda ademas
    // el valor EFECTIVO para que el frontend no tenga que replicar la regla de
    // herencia: el asistente de alta ya la necesita para el desglose de precio,
    // y ahi es justo donde una copia se desincronizaria.
    price_per_public_ip_hour: ownIpRate,
    effective_public_ip_price_per_hour: effectiveIpRate,
    effective_public_ip_price_per_month: effectiveIpRate * HORAS_MES,
    enabled: Boolean(row.enabled)
  }
}

router.get('/', authorize('plans.read'), asyncHandler(async (req, res) => {
  const query = db('plans').orderBy([{ column: 'sort_order' }, { column: 'price_per_hour' }])
  // Un usuario comun no tiene por que ver planes dados de baja: no puede
  // elegirlos y solo ensucian el catalogo.
  if (!req.user.permissions.includes('plans.manage')) query.where({ enabled: true })
  const settings = await billing.getSettings()
  return ok(res, (await query).map((row) => serialize(row, settings)))
}))

router.post('/', authorize('plans.manage'), validate(planSchema), asyncHandler(async (req, res) => {
  const dup = await db('plans').where({ name: req.body.name }).first()
  if (dup) throw ApiError.conflict(`Ya existe un plan llamado "${req.body.name}"`)

  const [id] = await db('plans').insert(req.body)
  const row = await db('plans').where({ id }).first()
  const settings = await billing.getSettings()
  await audit.record(req, { action: 'plan.create', targetType: 'plan', targetId: id, details: req.body })
  return created(res, serialize(row, settings))
}))

router.patch('/:id', authorize('plans.manage'), validate(planSchema.partial()), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const plan = await db('plans').where({ id }).first()
  if (!plan) throw ApiError.notFound(`No existe el plan ${id}`)

  if (req.body.name && req.body.name !== plan.name) {
    const dup = await db('plans').where({ name: req.body.name }).first()
    if (dup) throw ApiError.conflict(`Ya existe un plan llamado "${req.body.name}"`)
  }

  await db('plans').where({ id }).update({ ...req.body, updated_at: db.fn.now() })
  const row = await db('plans').where({ id }).first()
  const settings = await billing.getSettings()
  await audit.record(req, { action: 'plan.update', targetType: 'plan', targetId: id, details: req.body })

  // Cambiar el precio NO afecta a las VMs que ya existen: cada una lleva su
  // tarifa congelada en `vms.hourly_rate` desde que se creo. Se avisa para que
  // quien lo edita no crea que acaba de cambiarle la factura a todo el mundo.
  const affected = await db('vms').where({ plan_id: id }).count({ n: 'id' }).first()
  return ok(res, serialize(row, settings), {
    note: Number(affected.n) > 0
      ? `${affected.n} VM(s) siguen con la tarifa que tenían al crearse: el precio nuevo aplica solo a las próximas`
      : undefined
  })
}))

router.delete('/:id', authorize('plans.manage'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const plan = await db('plans').where({ id }).first()
  if (!plan) throw ApiError.notFound(`No existe el plan ${id}`)

  // Borrar deja `vms.plan_id` en NULL (ON DELETE SET NULL) y esas VMs pasarian
  // a parecer "a medida" en el panel, aunque siguen cobrando bien porque la
  // tarifa esta congelada en la VM. Deshabilitar es lo que se quiere el 99% de
  // las veces, asi que borrar con VMs vivas se rechaza.
  const inUse = await db('vms').where({ plan_id: id }).count({ n: 'id' }).first()
  if (Number(inUse.n) > 0) {
    throw ApiError.conflict(
      `El plan lo usan ${inUse.n} VM(s). Deshabilitalo (enabled = false) en vez de borrarlo: así deja de ofrecerse sin perder de dónde viene cada VM.`
    )
  }

  await db('plans').where({ id }).del()
  await audit.record(req, { action: 'plan.delete', targetType: 'plan', targetId: id, details: { name: plan.name } })
  return ok(res, { deleted: true })
}))

module.exports = router
