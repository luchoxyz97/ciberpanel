'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ok, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()
router.use(authenticate)

const listQuerySchema = z.object({
  action: z.string().max(64).optional(),
  target_type: z.string().max(32).optional(),
  // Filtrar por el objeto puntual y no solo por su tipo: es lo que permite el
  // "Ver registros" de una VM desde su menu. Con solo `target_type` lo unico
  // que se puede acotar es "todas las VMs", que sobre un historial largo no
  // sirve para diagnosticar una.
  //
  // `string` y NO `coerce.number()`, aunque siempre llegue un numero: la columna
  // es VARCHAR(64). Comparandola contra un entero, MariaDB tiene que convertir
  // *la columna* fila por fila, lo que anula el indice (target_type, target_id)
  // y degrada el filtro a un escaneo completo de una tabla que solo crece.
  target_id: z.string().max(64).optional(),
  actor_id: z.coerce.number().int().min(1).optional()
}).merge(paginationSchema)

router.get('/', authorize('audit.read'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q, { defaultLimit: 50 })

  const filtered = () => {
    const query = db('audit_log')
    if (q.action) query.where('audit_log.action', q.action)
    if (q.target_type) query.where('audit_log.target_type', q.target_type)
    if (q.target_id) query.where('audit_log.target_id', q.target_id)
    if (q.actor_id) query.where('audit_log.actor_user_id', q.actor_id)
    return query
  }

  const [{ total }] = await filtered().count({ total: 'audit_log.id' })
  const rows = await filtered()
    .leftJoin('users', 'users.id', 'audit_log.actor_user_id')
    .select('audit_log.*', 'users.email as actor_email')
    .orderBy('audit_log.id', 'desc')
    .limit(page.limit).offset(page.offset)

  return ok(res, rows, pageMeta(page, Number(total)))
}))

module.exports = router
