'use strict'

const crypto = require('node:crypto')
const jwt = require('jsonwebtoken')
const config = require('../config')
const db = require('../db/knex')

/**
 * Access token JWT de vida corta + refresh token opaco persistido (hasheado).
 * El refresh rota en cada uso: el anterior queda revocado, asi un token robado
 * deja de servir apenas el usuario legitimo renueva.
 */

function sha256 (value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

function signAccessToken (user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role_slug },
    config.jwt.secret,
    { expiresIn: config.jwt.accessTtl }
  )
}

function verifyAccessToken (token) {
  return jwt.verify(token, config.jwt.secret)
}

async function issueRefreshToken (userId, { userAgent, sourceIp } = {}) {
  const token = crypto.randomBytes(48).toString('base64url')
  const expiresAt = new Date(Date.now() + config.jwt.refreshTtlDays * 86400_000)

  await db('refresh_tokens').insert({
    user_id: userId,
    token_hash: sha256(token),
    expires_at: expiresAt,
    user_agent: userAgent ? String(userAgent).slice(0, 255) : null,
    source_ip: sourceIp || null
  })

  return { token, expiresAt }
}

/** Devuelve la fila del refresh token si es valido (existe, no revocado, no vencido). */
async function findValidRefreshToken (token) {
  const row = await db('refresh_tokens').where({ token_hash: sha256(token) }).first()
  if (!row) return null
  if (row.revoked_at) return null
  if (new Date(row.expires_at) <= new Date()) return null
  return row
}

async function revokeRefreshToken (token) {
  return db('refresh_tokens').where({ token_hash: sha256(token) }).update({ revoked_at: db.fn.now() })
}

async function revokeAllForUser (userId) {
  return db('refresh_tokens').where({ user_id: userId }).whereNull('revoked_at').update({ revoked_at: db.fn.now() })
}

/**
 * Borra los refresh tokens que ya no sirven.
 *
 * La tabla solo crecia: la rotacion emite uno nuevo en cada renovacion -- cuatro
 * por hora por pestana abierta-- y revocar solo marca `revoked_at`. Un ano de
 * uso normal son cientos de miles de filas que no responden ninguna pregunta.
 *
 * Los siete dias de gracia no son por si acaso: son para que quede rastro de una
 * sesion revocada hace poco si hay que investigar un incidente. Lo anterior a
 * eso ya esta en `audit_log`, que es donde va la historia.
 */
async function pruneExpired ({ graceDays = 7 } = {}) {
  return db('refresh_tokens')
    .where((b) => {
      b.where('expires_at', '<', db.raw('NOW() - INTERVAL ? DAY', [graceDays]))
        .orWhere((b2) => {
          b2.whereNotNull('revoked_at')
            .andWhere('revoked_at', '<', db.raw('NOW() - INTERVAL ? DAY', [graceDays]))
        })
    })
    .del()
}

module.exports = {
  signAccessToken,
  verifyAccessToken,
  issueRefreshToken,
  findValidRefreshToken,
  revokeRefreshToken,
  revokeAllForUser,
  pruneExpired
}
