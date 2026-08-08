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
  // en el alta/baja de una VM (ver services/vmProvisioning.js).
  //
  // Se aplica SOLO en caliente, y el panel NO persiste nada: `wg0.conf` se
  // administra a mano (mismo criterio que scripts/import-ips.js). Ese archivo
  // repone al levantar el tunel la IP publica del panel, la tabla de ruteo 100
  // y la salida a internet de todas las VMs; que el backend lo reescriba es un
  // riesgo que no paga lo que ahorra.
  //
  // Por eso el alta AVISA SIEMPRE, no solo cuando falla: sin las dos lineas en
  // `wg0.conf` la IP anda hasta el proximo reboot y despues desaparece sin que
  // nada lo registre, que es el peor final posible.
  const bridge = config.infra.bridge
  const lineas = [
    `PostUp = ip route add ${body.ip_address}/32 dev ${bridge} || true`,
    `PreDown = ip route del ${body.ip_address}/32 dev ${bridge} || true`
  ].join('\n')

  let warning
  try {
    await hostRoute.addRoute(body.ip_address, bridge)
    warning = `La ruta quedo aplicada en caliente, pero NO sobrevive a un reinicio del tunel. ` +
      `Agrega estas dos lineas en /etc/wireguard/wg0.conf:\n${lineas}`
  } catch (err) {
    warning = `No se pudo aplicar la ruta en caliente (${err.message}): la IP todavia no es alcanzable. ` +
      `Aplicala con "ip route add ${body.ip_address}/32 dev ${bridge}" y agrega estas dos lineas ` +
      `en /etc/wireguard/wg0.conf para que persista:\n${lineas}`
  }

  return created(res, { ...(await db('ip_pool').where({ id }).first()), warning })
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
  // Se quita en caliente. La contraparte en `wg0.conf` -si alguien la agrego al
  // dar de alta la IP- queda a mano: esta respuesta es 204 y cambiarla a 200 con
  // cuerpo seria un cambio de contrato por un aviso menor. Una linea sobrante
  // solo repone una ruta hacia una IP que ya no se le asigna a nadie, y lleva
  // `|| true`, asi que no rompe el levantado del tunel.
  await hostRoute.delRoute(current.ip_address, config.infra.bridge).catch(() => {})
  await audit.record(req, { action: 'ippool.delete', targetType: 'ip', targetId: id, details: { ip_address: current.ip_address } })
  return noContent(res)
}))

module.exports = router
