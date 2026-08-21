'use strict'

/**
 * Convenciones de respuesta de la API:
 *   exito -> { data, meta? }
 *   error -> { error: { code, message, details? } }
 */

function ok (res, data, meta) {
  return res.json(meta ? { data, meta } : { data })
}

function created (res, data) {
  return res.status(201).json({ data })
}

/**
 * 202: el trabajo ARRANCO y todavia no termino.
 *
 * Se distingue de `created` a proposito. Una publicacion de plantilla tarda
 * minutos -- `qemu-img convert` sobre 12 GB-- y no puede vivir en el request:
 * este panel se administra desde el telefono, donde la pantalla se bloquea y la
 * conexion se corta. El cuerpo trae el id con el que despues se pregunta como
 * viene.
 */
function accepted (res, data) {
  return res.status(202).json({ data })
}

function noContent (res) {
  return res.status(204).end()
}

/** Envuelve un handler async para que sus rechazos lleguen al middleware de errores. */
function asyncHandler (fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
}

/** Normaliza ?page & ?limit a valores seguros para paginar. */
function pagination (query, { defaultLimit = 25, maxLimit = 100 } = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1)
  const limit = Math.min(maxLimit, Math.max(1, Number.parseInt(query.limit, 10) || defaultLimit))
  return { page, limit, offset: (page - 1) * limit }
}

function pageMeta ({ page, limit }, total) {
  return { page, limit, total, pages: Math.ceil(total / limit) || 1 }
}

module.exports = { ok, created, accepted, noContent, asyncHandler, pagination, pageMeta }
