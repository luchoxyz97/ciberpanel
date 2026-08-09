'use strict'

const config = require('../config')
const { ApiError } = require('../utils/errors')
const { resolveLocale, translate } = require('../i18n')

/**
 * El UNICO lugar donde se renderizan los mensajes de error en el idioma del
 * pedido.
 *
 * Concentrarlo acá es lo que evita tener que pasar `locale` por las firmas de
 * `vmProvisioning.js`, `networkEngine.js`, `billing.js` y los allocators, que no
 * tienen `req` y nunca lo van a tener. Los servicios lanzan con una CLAVE; la
 * traduccion ocurre cuando el error ya volvio al request.
 *
 * Se emite ademas `message_key` en el cuerpo: el panel no lo necesita -- su
 * `errorMessage()` sigue usando `message`, sin un solo cambio-- pero deja la
 * puerta abierta a un cliente que quiera renderizar por su cuenta.
 */

function notFoundHandler (req, res) {
  const locale = resolveLocale(req)
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `${translate(locale, 'errors.http.notFound')}: ${req.method} ${req.originalUrl}`,
      message_key: 'errors.http.notFound'
    }
  })
}

// eslint-disable-next-line no-unused-vars -- Express identifica el handler de errores por su aridad
function errorHandler (err, req, res, next) {
  const locale = resolveLocale(req)

  if (err instanceof ApiError) {
    // Con clave se traduce; sin clave sale el texto tal cual, que es lo que
    // hacen hoy los ~95 errores de infraestructura sin migrar.
    const traducido = err.messageKey ? translate(locale, err.messageKey, err.params) : null
    return res.status(err.status).json({
      error: {
        code: err.code,
        message: traducido || err.message,
        ...(err.messageKey ? { message_key: err.messageKey } : {}),
        ...(err.details ? { details: err.details } : {})
      }
    })
  }

  // Cuerpo mal formado o demasiado grande: lo detecta express.json(), que ya
  // trae el status correcto pero no el formato de error de la API.
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    const key = err.type === 'entity.too.large' ? 'errors.http.payloadTooLarge' : 'errors.http.invalidJson'
    return res.status(err.status || 400).json({
      error: {
        code: err.type === 'entity.too.large' ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
        message: translate(locale, key),
        message_key: key
      }
    })
  }

  // Violaciones de integridad de MySQL/MariaDB traducidas a algo accionable.
  if (err.code === 'ER_DUP_ENTRY') {
    return res.status(409).json({
      error: { code: 'CONFLICT', message: translate(locale, 'errors.db.duplicate'), message_key: 'errors.db.duplicate' }
    })
  }
  if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.code === 'ER_NO_REFERENCED_ROW_2') {
    return res.status(409).json({
      error: { code: 'CONFLICT', message: translate(locale, 'errors.db.referenced'), message_key: 'errors.db.referenced' }
    })
  }

  console.error(`[error] ${req.method} ${req.originalUrl}:`, err)
  res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: translate(locale, 'errors.http.internal'),
      message_key: 'errors.http.internal',
      ...(config.env !== 'production' ? { details: { message: err.message, stack: err.stack } } : {})
    }
  })
}

module.exports = { notFoundHandler, errorHandler }
