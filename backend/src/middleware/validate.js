'use strict'

const { ApiError } = require('../utils/errors')

/**
 * Valida `body`, `query` o `params` contra un schema de Zod y reemplaza el
 * valor original por el parseado (con coerciones y defaults ya aplicados).
 */
function validate (schema, source = 'body') {
  return (req, res, next) => {
    const result = schema.safeParse(req[source])
    if (!result.success) {
      const details = result.error.issues.map(i => ({
        field: i.path.join('.') || source,
        message: i.message
      }))
      return next(ApiError.badRequest('Datos invalidos', details))
    }
    // req.query es un getter de solo lectura en Express 5.
    if (source === 'query') req.validatedQuery = result.data
    else req[source] = result.data
    next()
  }
}

module.exports = { validate }
