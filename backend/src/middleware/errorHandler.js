'use strict'

const config = require('../config')
const { ApiError } = require('../utils/errors')

function notFoundHandler (req, res) {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: `No existe la ruta ${req.method} ${req.originalUrl}` }
  })
}

// eslint-disable-next-line no-unused-vars -- Express identifica el handler de errores por su aridad
function errorHandler (err, req, res, next) {
  if (err instanceof ApiError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) }
    })
  }

  // Cuerpo mal formado o demasiado grande: lo detecta express.json(), que ya
  // trae el status correcto pero no el formato de error de la API.
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(err.status || 400).json({
      error: {
        code: err.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
        message: err.type === 'entity.too.large' ? 'El cuerpo de la peticion es demasiado grande' : 'El cuerpo de la peticion no es JSON valido'
      }
    })
  }

  // Violaciones de integridad de MySQL/MariaDB traducidas a algo accionable.
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({
      error: { code: 'CONFLICT', message: 'Ya existe un registro con ese valor unico' }
    })
  }
  if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_NO_REFERENCED_ROW_2') {
    return res.status(409).json({
      error: { code: 'CONFLICT', message: 'La operacion viola una referencia entre tablas' }
    })
  }

  console.error(`[error] ${req.method} ${req.originalUrl}:`, err)
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Error interno del servidor',
      ...(config.env !== 'production' ? { details: { message: err.message, stack: err.stack } } : {})
    }
  })
}

module.exports = { notFoundHandler, errorHandler }
