'use strict'

const express = require('express')
const db = require('../db/knex')
const audit = require('../middleware/audit')
const billing = require('../services/billing')
const networkEngine = require('../services/networkEngine')
const { authenticate, authorize, hasPermission } = require('../middleware/auth')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')
const { HORAS_MES } = require('../utils/schemas')

/**
 * Operaciones de red que no cuelgan de una VM particular. `resync` es
 * soporte/debug (fuerza reconciliar el ruleset contra la base). `cutover` es
 * la operacion critica de una sola vez que pasa de "hoy sin filtro entrante"
 * a deny-by-default -exclusiva de superadmin, auditada, con su propio
 * runbook (docs/runbook-network.md). Ninguna corre sola: alguien tiene que
 * invocarla explicitamente.
 */

const router = express.Router()
router.use(authenticate)


/**
 * Lo que el asistente de alta necesita saber de la red, y NADA MAS.
 *
 * No es un `GET /network/bridges` recortado: es otro recurso. Al usuario no le
 * interesa que bridges hay -- ni tiene por que saber que existe un `vmlan` --,
 * le interesa si puede pedir una IP publica y cuanto le va a costar. Devolviendo
 * solo eso, la topologia (subredes, gateways, la IP de salida compartida) no
 * sale del backend en ningun momento, y no hace falta darle a un usuario comun
 * `network.bridges.read`, que es un permiso de infraestructura y ademas habilita
 * `GET /network/bridges/:id`.
 *
 * Se autoriza con `vms.create`, que el rol Usuario ya tiene: si podes crear una
 * VM, podes saber que opciones de red tiene esa VM.
 */
router.get('/options', authorize('vms.create'), asyncHandler(async (req, res) => {
  const [dedicated, nat] = await Promise.all([
    db('network_bridges').where({ mode: 'dedicated_ip', enabled: true }).first(),
    db('network_bridges').where({ mode: 'nat_shared', enabled: true }).first()
  ])
  const [{ free }] = await db('ip_pool').where({ status: 'free' }).count({ free: 'id' })
  const settings = await billing.getSettings()
  const pricePerHour = Number(settings.price_per_public_ip_hour)

  return ok(res, {
    public_ip: {
      // El asistente tiene que poder DESHABILITAR el check y explicar por que,
      // en vez de dejar completar todo el formulario para fallar con un 409 al
      // confirmar, que es lo que pasaba antes.
      available: Boolean(dedicated) && Number(free) > 0,
      // Precio BASE. Un plan puede pisarlo con el suyo: el desglose fino sale de
      // `effective_public_ip_price_per_hour` de cada plan (ver routes/plans.js).
      price_per_hour: pricePerHour,
      price_per_month: pricePerHour * HORAS_MES,
      // Cuantas quedan es informacion de capacidad: se le da a quien administra
      // el pool. Al usuario le alcanza con el booleano de arriba.
      free_ips: hasPermission(req.user, 'ippool.read') ? Number(free) : undefined
    },
    private: { available: Boolean(nat) }
  })
}))

router.post('/resync', authorize('network.resync'), asyncHandler(async (req, res) => {
  await networkEngine.syncAllRules()
  await audit.record(req, { action: 'network.resync', targetType: 'network' })
  return ok(res, { synced: true })
}))

router.post('/cutover', authorize('network.cutover'), asyncHandler(async (req, res) => {
  const settings = await db('network_settings').where({ id: 1 }).first()
  if (settings && settings.cutover_active) {
    throw ApiError.conflict('El cutover a deny-by-default ya esta activo')
  }

  await db('network_settings').where({ id: 1 }).update({ cutover_active: true, cutover_at: db.fn.now(), updated_at: db.fn.now() })
  await networkEngine.syncAllRules()

  await audit.record(req, { action: 'network.cutover', targetType: 'network', details: { note: 'deny-by-default activado; ip filter FORWARD sigue en accept, cambiarla a mano segun el runbook' } })
  return ok(res, { cutover_active: true })
}))

module.exports = router
