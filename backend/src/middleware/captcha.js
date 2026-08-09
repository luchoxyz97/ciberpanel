'use strict'

const captcha = require('../services/captcha')
const { asyncHandler } = require('../utils/http')

/**
 * Exige un captcha valido para esta ruta.
 *
 * Se monta ANTES de `validate(schema)` y no despues, y eso importa: el captcha
 * es lo que decide si vale la pena mirar el pedido. Al reves, un bot obtendria
 * de regalo el validador de correos y la respuesta "esa contraseña es corta"
 * sin resolver nada.
 *
 * `accion` tiene que coincidir con la que el frontend le pasa a
 * `grecaptcha.execute(siteKey, { action })`. No es decorativa: es lo que impide
 * que un token pedido en el login sirva para registrar cuentas (ver la condicion
 * 3 en `services/captcha.js`).
 *
 * Sin claves configuradas deja pasar sin hacer nada -- lo resuelve
 * `captcha.verificar`, que devuelve `ok` cuando no hay captcha--, asi que montar
 * esto es seguro en un despliegue que todavia no lo activo.
 *
 * El token viaja en el body como `captcha_token`. Los schemas de esas rutas lo
 * declaran opcional para que zod no lo borre al parsear; quien lo vuelve
 * obligatorio de verdad es este middleware, y solo cuando hay captcha.
 */
function requireCaptcha (accion) {
  return asyncHandler(async (req, _res, next) => {
    await captcha.assertValido(req.body?.captcha_token, { action: accion, ip: req.ip })
    next()
  })
}

module.exports = { requireCaptcha }
