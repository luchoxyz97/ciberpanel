'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const billing = require('../services/billing')
const trialAccounts = require('../services/trialAccounts')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ok, created, asyncHandler } = require('../utils/http')
const { ApiError } = require('../utils/errors')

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
  // Si una cuenta de prueba puede elegirlo. Distinto de `enabled`: aquel saca el
  // plan del catalogo, este lo deja a la vista pero sin poder elegirse -- que es
  // el punto, porque el plan que un trial no puede tomar es el argumento para que
  // pague.
  trial_allowed: z.boolean().optional(),
  sort_order: z.coerce.number().int().min(0).optional()
})


/**
 * `esTrial` es la condicion de QUIEN PREGUNTA, y la elegibilidad sale ya resuelta
 * en `selectable`.
 *
 * Se resuelve en el servidor por el mismo motivo que
 * `effective_public_ip_price_per_hour`: para que la pantalla no tenga que
 * replicar la regla. Y ademas por uno mas fuerte -- el frontend hoy NO tiene forma
 * confiable de saber si el usuario es trial. `AuthUser` no trae el flag, y el
 * `reason: 'trial'` de `/network/options` esta enmascarado por precedencia: con el
 * bridge dedicado apagado, un trial recibe `'no_bridge'` y creeria que puede
 * elegir cualquier plan.
 */
function serialize (row, settings, esTrial = false) {
  const ownIpRate = row.price_per_public_ip_hour === null || row.price_per_public_ip_hour === undefined
    ? null
    : Number(row.price_per_public_ip_hour)
  const effectiveIpRate = billing.publicIpRate(row, settings)
  const trialAllowed = Boolean(row.trial_allowed)

  return {
    ...row,
    // La tarifa horaria es lo unico que se manda, y en la unidad de venta la
    // convierte el frontend con su `HORAS_POR_UNIDAD`.
    //
    // Antes viajaba tambien `price_per_month`, ya multiplicado por 730. Eso dejo
    // de tener sentido cuando la unidad se elige (`billing_settings.price_unit`):
    // un campo que se llama "per_month" y trae minutos miente, y quitarle el
    // nombre lo deja siendo "la tarifa por el factor de una tabla que el
    // frontend ya tiene". No es una regla de negocio, es una multiplicacion.
    //
    // La herencia del precio de IP SI es una regla, y por eso `effective_*` se
    // queda: replicarla en la pantalla es donde una copia se desincronizaria.
    price_per_hour: Number(row.price_per_hour),
    // `null` = el plan no fija precio de IP y sigue al global.
    price_per_public_ip_hour: ownIpRate,
    effective_public_ip_price_per_hour: effectiveIpRate,
    // Los booleanos van DESPUES del spread: MariaDB los devuelve como 0/1 y el
    // `...row` de arriba trae el crudo. Es la misma correccion que ya tenia
    // `enabled`, y el motivo por el que conviene que sigan juntos.
    enabled: Boolean(row.enabled),
    trial_allowed: trialAllowed,
    // El motivo va al lado del booleano y no en su lugar: el asistente lo usa
    // para decir POR QUE no se puede, y hoy hay un solo motivo pero no tiene por
    // que seguir habiendo uno solo.
    selectable: !(esTrial && !trialAllowed),
    not_selectable_reason: esTrial && !trialAllowed ? 'trial' : null
  }
}

router.get('/', authorize('plans.read'), asyncHandler(async (req, res) => {
  const query = db('plans').orderBy([{ column: 'sort_order' }, { column: 'price_per_hour' }])
  // Un usuario comun no tiene por que ver planes dados de baja: no puede
  // elegirlos y solo ensucian el catalogo.
  if (!req.user.permissions.includes('plans.manage')) query.where({ enabled: true })
  const settings = await billing.getSettings()
  // A diferencia de `enabled`, por `trial_allowed` NO se filtra: el pedido es
  // grisarlo, no esconderlo. Un plan que no podes elegir todavia es el motivo por
  // el que conviene pagar, y esconderlo lo convierte en una funcion que nadie
  // sabe que existe.
  const esTrial = await trialAccounts.esTrial(req.user.id)
  return ok(res, (await query).map((row) => serialize(row, settings, esTrial)))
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
