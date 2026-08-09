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

/**
 * El vencimiento lo escribe y lo compara la BASE, nunca el reloj de Node.
 *
 * La conexion declara `timezone: 'Z'` (knexfile) y MariaDB corre con
 * `time_zone = SYSTEM` sobre un host en UTC-3. Con esa combinacion, un `Date`
 * de JS insertado en una columna TIMESTAMP vuelve identico al leerlo desde JS
 * --el driver lo convierte en las dos direcciones-- pero queda **tres horas
 * adelantado para SQL**: mysql2 manda el string en UTC y MariaDB lo interpreta
 * como hora local.
 *
 * Eso no se nota mientras se escriba y se lea desde el mismo lado. Se nota
 * cuando los dos lados se mezclan, que es lo que pasaba aca: `expires_at` se
 * escribia desde JS, pero `pruneExpired` lo compara con `NOW()`. Medido: un
 * token de 30 dias le duraba 30.125 a SQL.
 *
 * Con `NOW() + INTERVAL` la columna queda en la misma escala que `revoked_at`
 * y `created_at`, que ya se escriben con `NOW()` y con el DEFAULT de la tabla.
 */
async function issueRefreshToken (userId, { userAgent, sourceIp } = {}) {
  const token = crypto.randomBytes(48).toString('base64url')
  const dias = config.jwt.refreshTtlDays

  await db('refresh_tokens').insert({
    user_id: userId,
    token_hash: sha256(token),
    expires_at: db.raw('NOW() + INTERVAL ? DAY', [dias]),
    user_agent: userAgent ? String(userAgent).slice(0, 255) : null,
    source_ip: sourceIp || null
  })

  // El instante devuelto se calcula acá y no se relee de la fila: `NOW()` de
  // MariaDB y `Date.now()` de Node son el MISMO instante expresado en husos
  // distintos, así que este `Date` es el vencimiento real. Releerlo costaría un
  // roundtrip mas en un camino que corre cuatro veces por hora por pestaña, y
  // ademas volveria a cruzar la frontera que este cambio vino a cerrar.
  return { token, expiresAt: new Date(Date.now() + dias * 86400_000) }
}

/** Devuelve la fila del refresh token si es valido (existe, no revocado, no vencido). */
async function findValidRefreshToken (token) {
  // La vigencia la decide la base, en la misma consulta: comparar la columna
  // contra `new Date()` de Node es justo la mezcla que corre las tres horas.
  const row = await db('refresh_tokens')
    .where({ token_hash: sha256(token) })
    .whereNull('revoked_at')
    .whereRaw('expires_at > NOW()')
    .first()

  return row || null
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
