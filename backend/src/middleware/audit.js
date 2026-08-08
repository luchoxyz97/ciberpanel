'use strict'

const db = require('../db/knex')

const SENSITIVE = new Set(['password', 'password_hash', 'token', 'refresh_token', 'new_password', 'current_password'])

function redact (obj) {
  if (!obj || typeof obj !== 'object') return obj
  const out = {}
  for (const [k, v] of Object.entries(obj)) {
    out[k] = SENSITIVE.has(k) ? '[redacted]' : v
  }
  return out
}

/**
 * Registra una entrada en la bitacora. No lanza: un fallo de auditoria no debe
 * tumbar la operacion de negocio, solo quedar en el log del proceso.
 */
async function record (req, { action, targetType = null, targetId = null, details = null }) {
  try {
    await db('audit_log').insert({
      actor_user_id: req.user ? req.user.id : null,
      action,
      target_type: targetType,
      target_id: targetId != null ? String(targetId) : null,
      details: details ? JSON.stringify(redact(details)) : null,
      source_ip: req.ip || null
    })
  } catch (err) {
    console.error(`[audit] no se pudo registrar "${action}":`, err.message)
  }
}

module.exports = { record, redact }
