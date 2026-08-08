'use strict'

const net = require('node:net')
const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const audit = require('../middleware/audit')
const hostInventory = require('../services/hostInventory')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

/**
 * Infraestructura del host: exclusivo de Super Administrador. La lectura
 * (`network.bridges.read`) tambien la tiene `admin`, para poder diagnosticar
 * en que red quedo una VM; la escritura (`network.bridges.manage`) es solo
 * superadmin (ver src/config/rbac.js).
 */

const router = express.Router()
router.use(authenticate)

const ipv4 = z.string().refine(v => net.isIPv4(v), { message: 'Debe ser una IPv4 valida' })
const cidr = z.string().refine(v => {
  const [ip, prefix] = v.split('/')
  return net.isIPv4(ip) && prefix !== undefined && Number(prefix) >= 0 && Number(prefix) <= 32
}, { message: 'Debe ser un CIDR IPv4 valido, ej. 172.20.0.0/24' })

const fields = z.object({
  name: z.string().min(1).max(32),
  mode: z.enum(['dedicated_ip', 'nat_shared']),
  subnet_cidr: cidr.optional(),
  gateway_ip: ipv4,
  mtu: z.number().int().min(576).max(9000).default(1400),
  nat_gateway_ip: ipv4.optional(),
  is_default: z.boolean().default(false),
  enabled: z.boolean().default(true),
  notes: z.string().max(255).optional()
})

const baseSchema = fields.refine(v => v.mode !== 'nat_shared' || Boolean(v.subnet_cidr), {
  message: 'subnet_cidr es obligatorio para mode=nat_shared', path: ['subnet_cidr']
})

const updateSchema = nonEmptyPatch(fields.partial())


async function withLinkStatus (row) {
  return { ...row, link_exists: await hostInventory.linkExists(row.name) }
}

/** Exactamente un bridge con is_default=true en todo momento. */
async function setAsDefault (id, trx) {
  await trx('network_bridges').where('id', '<>', id).update({ is_default: false, updated_at: trx.fn.now() })
  await trx('network_bridges').where({ id }).update({ is_default: true, updated_at: trx.fn.now() })
}

router.get('/', authorize('network.bridges.read'), asyncHandler(async (req, res) => {
  const rows = await db('network_bridges').select('*').orderBy('id')
  return ok(res, await Promise.all(rows.map(withLinkStatus)))
}))

router.get('/:id', authorize('network.bridges.read'), asyncHandler(async (req, res) => {
  const row = await db('network_bridges').where({ id: Number(req.params.id) }).first()
  if (!row) throw ApiError.notFound(`No existe el bridge ${req.params.id}`)
  return ok(res, await withLinkStatus(row))
}))

router.post('/', authorize('network.bridges.manage'), validate(baseSchema), asyncHandler(async (req, res) => {
  const body = req.body
  if (await db('network_bridges').where({ name: body.name }).first()) {
    throw ApiError.conflict(`Ya existe un bridge llamado "${body.name}"`)
  }

  let id
  await db.transaction(async (trx) => {
    ;[id] = await trx('network_bridges').insert(body)
    if (body.is_default) await setAsDefault(id, trx)
  })

  await audit.record(req, { action: 'network_bridge.create', targetType: 'network_bridge', targetId: id, details: body })
  return created(res, await withLinkStatus(await db('network_bridges').where({ id }).first()))
}))

router.patch('/:id', authorize('network.bridges.manage'), validate(updateSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('network_bridges').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe el bridge ${id}`)

  if (req.body.name && req.body.name !== current.name) {
    const dup = await db('network_bridges').where({ name: req.body.name }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya existe un bridge llamado "${req.body.name}"`)
  }

  const nextMode = req.body.mode || current.mode
  const nextSubnet = req.body.subnet_cidr !== undefined ? req.body.subnet_cidr : current.subnet_cidr
  if (nextMode === 'nat_shared' && !nextSubnet) {
    throw ApiError.badRequest('subnet_cidr es obligatorio para mode=nat_shared')
  }

  await db.transaction(async (trx) => {
    await trx('network_bridges').where({ id }).update({ ...req.body, updated_at: trx.fn.now() })
    if (req.body.is_default) await setAsDefault(id, trx)
  })

  await audit.record(req, { action: 'network_bridge.update', targetType: 'network_bridge', targetId: id, details: req.body })
  return ok(res, await withLinkStatus(await db('network_bridges').where({ id }).first()))
}))

router.delete('/:id', authorize('network.bridges.manage'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('network_bridges').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe el bridge ${id}`)

  const [{ enUso }] = await db('vms').where({ network_bridge_id: id }).count({ enUso: 'id' })
  if (Number(enUso) > 0) throw ApiError.conflict(`El bridge "${current.name}" tiene ${enUso} VM(s) asignadas: no se puede borrar`)
  if (current.is_default) throw ApiError.conflict('No se puede borrar el bridge por defecto: marca otro como default primero')

  await db('network_bridges').where({ id }).del()
  await audit.record(req, { action: 'network_bridge.delete', targetType: 'network_bridge', targetId: id, details: { name: current.name } })
  return noContent(res)
}))

module.exports = router
