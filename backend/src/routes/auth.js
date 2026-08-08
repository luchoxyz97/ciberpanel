'use strict'

const express = require('express')
const bcrypt = require('bcrypt')
const { z } = require('zod')

const db = require('../db/knex')
const tokens = require('../services/tokens')
const userContext = require('../services/userContext')
const audit = require('../middleware/audit')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')

const router = express.Router()

const loginSchema = z.object({
  email: z.string().email('Email invalido'),
  password: z.string().min(1, 'La contrasena es obligatoria')
})

const refreshSchema = z.object({
  refresh_token: z.string().min(1)
})

async function loadUserForAuth (where) {
  return db('users')
    .join('roles', 'roles.id', 'users.role_id')
    .where(where)
    .select(
      'users.id', 'users.email', 'users.password_hash', 'users.full_name', 'users.status',
      'users.credits', 'users.role_id', 'roles.slug as role_slug', 'roles.name as role_name',
      'roles.level as role_level'
    )
    .first()
}

/**
 * Usuario tal como lo consume el frontend.
 *
 * `permissions` es OBLIGATORIO aca: el panel decide que botones y que rutas
 * mostrar con `hasPermission()`, que lee este arreglo. Si `/login` o `/refresh`
 * lo omiten, el frontend guarda un usuario sin permisos y esconde TODA la UI de
 * administracion, incluso para un superadmin.
 *
 * Ese era un bug real y silencioso: el `AuthGuard` solo consulta `/auth/me`
 * cuando NO hay usuario en el store, asi que tras un login exitoso -- que si
 * dejaba usuario, pero sin permisos -- nunca llegaba a completarlos, y no habia
 * ningun error visible en ningun lado.
 *
 * La forma tiene que ser IDENTICA a la de `/auth/me` -- `role.level` incluido.
 * El panel siembra la caché de `/auth/me` con lo que devuelve el login para no
 * repetir el pedido, asi que cualquier campo que falte acá aparece como
 * `undefined` hasta la primera revalidacion, sin que nada avise.
 */
async function publicUser (user) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    status: user.status,
    credits: Number(user.credits),
    role: { id: user.role_id, slug: user.role_slug, name: user.role_name, level: user.role_level },
    permissions: await userContext.permissionsForRole(user.role_id)
  }
}

router.post('/login', validate(loginSchema), asyncHandler(async (req, res) => {
  const { email, password } = req.body
  const user = await loadUserForAuth({ 'users.email': email })

  // Mismo mensaje para usuario inexistente y contrasena incorrecta, para no
  // filtrar que direcciones estan registradas.
  const valid = user && await bcrypt.compare(password, user.password_hash)
  if (!valid) {
    await audit.record(req, { action: 'auth.login.failed', targetType: 'user', details: { email } })
    throw ApiError.unauthorized('Email o contrasena incorrectos')
  }
  if (user.status !== 'active') throw ApiError.accountSuspended()

  const accessToken = tokens.signAccessToken(user)
  const refresh = await tokens.issueRefreshToken(user.id, {
    userAgent: req.get('user-agent'),
    sourceIp: req.ip
  })

  await db('users').where({ id: user.id }).update({ last_login_at: db.fn.now() })
  await audit.record(req, { action: 'auth.login', targetType: 'user', targetId: user.id })

  return ok(res, {
    access_token: accessToken,
    refresh_token: refresh.token,
    refresh_expires_at: refresh.expiresAt,
    user: await publicUser(user)
  })
}))

router.post('/refresh', validate(refreshSchema), asyncHandler(async (req, res) => {
  const row = await tokens.findValidRefreshToken(req.body.refresh_token)
  if (!row) throw ApiError.unauthorized('Refresh token invalido o expirado')

  const user = await loadUserForAuth({ 'users.id': row.user_id })
  if (!user) throw ApiError.unauthorized('El usuario ya no existe')
  if (user.status !== 'active') throw ApiError.accountSuspended()

  // Rotacion: el refresh usado se revoca y se emite uno nuevo.
  await tokens.revokeRefreshToken(req.body.refresh_token)
  const refresh = await tokens.issueRefreshToken(user.id, {
    userAgent: req.get('user-agent'),
    sourceIp: req.ip
  })

  return ok(res, {
    access_token: tokens.signAccessToken(user),
    refresh_token: refresh.token,
    refresh_expires_at: refresh.expiresAt,
    user: await publicUser(user)
  })
}))

router.post('/logout', validate(refreshSchema), asyncHandler(async (req, res) => {
  await tokens.revokeRefreshToken(req.body.refresh_token)
  return ok(res, { revoked: true })
}))

router.get('/me', authenticate, asyncHandler(async (req, res) => {
  return ok(res, {
    id: req.user.id,
    email: req.user.email,
    full_name: req.user.full_name,
    status: req.user.status,
    credits: Number(req.user.credits),
    role: { id: req.user.role_id, slug: req.user.role_slug, name: req.user.role_name, level: req.user.role_level },
    permissions: req.user.permissions
  })
}))

module.exports = router
