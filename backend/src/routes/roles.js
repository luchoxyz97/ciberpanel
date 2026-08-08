'use strict'

const express = require('express')
const db = require('../db/knex')
const { authenticate, authorize } = require('../middleware/auth')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Se monta en `/api` porque expone dos recursos hermanos, `/roles` y
 * `/permissions`. Por eso `authenticate` va por ruta y no con `router.use()`:
 * un middleware a nivel de router montado en el prefijo generico interceptaria
 * cualquier URL inexistente bajo /api y devolveria 401 en lugar de 404.
 */
const router = express.Router()

/** Roles con la lista de permisos de cada uno. */
router.get('/roles', authenticate, authorize('roles.read'), asyncHandler(async (req, res) => {
  const roles = await db('roles').select('id', 'slug', 'name', 'description', 'level').orderBy('level', 'desc')

  const mapping = await db('role_permissions')
    .join('permissions', 'permissions.id', 'role_permissions.permission_id')
    .select('role_permissions.role_id', 'permissions.slug')

  const byRole = new Map()
  for (const { role_id: roleId, slug } of mapping) {
    if (!byRole.has(roleId)) byRole.set(roleId, [])
    byRole.get(roleId).push(slug)
  }

  return ok(res, roles.map(r => ({ ...r, permissions: byRole.get(r.id) || [] })))
}))

router.get('/permissions', authenticate, authorize('roles.read'), asyncHandler(async (req, res) => {
  const permissions = await db('permissions').select('id', 'slug', 'description').orderBy('slug')
  return ok(res, permissions)
}))

module.exports = router
