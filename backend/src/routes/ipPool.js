'use strict'

const net = require('node:net')
const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const hostRoute = require('../services/hostRoute')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()
router.use(authenticate)

const ipv4 = z.string().refine(v => net.isIPv4(v), { message: 'Debe ser una IPv4 valida' })

const createSchema = z.object({
  ip_address: ipv4,
  prefix_len: z.number().int().min(1).max(32).default(32),
  gateway: ipv4.optional(),
  mtu: z.number().int().min(576).max(9000).optional(),
  status: z.enum(['free', 'reserved']).default('free'),
  notes: z.string().max(255).optional()
})

const updateSchema = nonEmptyPatch(z.object({
  gateway: ipv4.optional(),
  mtu: z.number().int().min(576).max(9000).optional(),
  // No se permite pasar a 'assigned' a mano: eso lo hace el alta de una VM.
  status: z.enum(['free', 'reserved']).optional(),
  notes: z.string().max(255).optional()
}))

const listQuerySchema = z.object({
  status: z.enum(['free', 'assigned', 'reserved']).optional()
}).merge(paginationSchema)

router.get('/', authorize('ippool.read'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q, { defaultLimit: 50 })

  const filtered = () => {
    const query = db('ip_pool')
    if (q.status) query.where({ status: q.status })
    return query
  }

  const [{ total }] = await filtered().count({ total: 'id' })
  const rows = await filtered()
    .leftJoin('vms', 'vms.id', 'ip_pool.assigned_vm_id')
    .select('ip_pool.*', 'vms.name as vm_name')
    // Ordenar por valor numerico: las IPs son /32 sueltas, no un rango contiguo.
    .orderByRaw('INET_ATON(ip_pool.ip_address)')
    .limit(page.limit).offset(page.offset)

  const [{ free }] = await db('ip_pool').where({ status: 'free' }).count({ free: 'id' })
  return ok(res, rows, { ...pageMeta(page, Number(total)), free: Number(free) })
}))

router.post('/', authorize('ippool.write'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body

  if (await db('ip_pool').where({ ip_address: body.ip_address }).first()) {
    throw ApiError.conflict(`La IP ${body.ip_address} ya esta en el pool`)
  }

  const [id] = await db('ip_pool').insert({
    ...body,
    gateway: body.gateway || config.infra.gateway,
    mtu: body.mtu || config.infra.mtu
  })

  await audit.record(req, { action: 'ippool.create', targetType: 'ip', targetId: id, details: body })

  // La ruta /32 es propia del POOL (vale para toda IP del pool, este o no
  // asignada a una VM), no de una VM en particular -por eso se aplica aca y no
  // en el alta/baja de una VM (ver services/vmProvisioning.js). Se aplica en
  // caliente; persistirla en wg0.conf para que sobreviva un reinicio del
  // tunel queda para la Fase 3.
  let warning
  try {
    await hostRoute.addRoute(body.ip_address, config.infra.bridge)
  } catch (err) {
    warning = `No se pudo aplicar la ruta en caliente (${err.message}). Agregala a mano: ip route add ${body.ip_address}/32 dev ${config.infra.bridge}`
  }

  return created(res, { ...(await db('ip_pool').where({ id }).first()), ...(warning ? { warning } : {}) })
}))

router.patch('/:id', authorize('ippool.write'), validate(updateSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('ip_pool').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la IP ${id} en el pool`)

  if (req.body.status && current.status === 'assigned') {
    throw ApiError.conflict(`La IP ${current.ip_address} esta asignada a una VM: liberala desde la VM`)
  }

  await db('ip_pool').where({ id }).update({ ...req.body, updated_at: db.fn.now() })
  await audit.record(req, { action: 'ippool.update', targetType: 'ip', targetId: id, details: req.body })
  return ok(res, await db('ip_pool').where({ id }).first())
}))

router.delete('/:id', authorize('ippool.write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('ip_pool').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la IP ${id} en el pool`)
  if (current.status === 'assigned') {
    throw ApiError.conflict(`La IP ${current.ip_address} esta asignada a una VM y no se puede quitar del pool`)
  }

  await db('ip_pool').where({ id }).del()
  await hostRoute.delRoute(current.ip_address, config.infra.bridge).catch(() => {})
  await audit.record(req, { action: 'ippool.delete', targetType: 'ip', targetId: id, details: { ip_address: current.ip_address } })
  return noContent(res)
}))

module.exports = router
