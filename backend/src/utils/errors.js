'use strict'

/**
 * Error de aplicacion con codigo HTTP y un `code` estable que el frontend puede
 * discriminar sin parsear mensajes.
 *
 * ------------------------------------------------------------------------
 * DOS FORMAS DE CONSTRUIRLO, Y LAS DOS SON VALIDAS
 * ------------------------------------------------------------------------
 *
 * Las factories de siempre reciben un TEXTO y siguen funcionando igual. Las que
 * terminan en `Key` reciben una CLAVE del catalogo (`src/i18n/messages.js`) y
 * dejan que `errorHandler` la renderice en el idioma del pedido.
 *
 * La convivencia es deliberada: hay 131 sitios que lanzan errores y solo ~35 los
 * puede ver un usuario normal. Migrar todos de una seria una PR imposible de
 * revisar, y los ~95 restantes -- que solo alcanza un superadmin operando
 * infraestructura-- no ganan nada con estar traducidos. Un error sin clave sale
 * con su texto tal cual, que es exactamente lo que hace hoy.
 */
class ApiError extends Error {
  constructor (status, code, message, details = null, messageKey = null, params = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
    /** Clave del catalogo. Si esta, `errorHandler` la traduce. */
    this.messageKey = messageKey
    /** Variables de interpolacion del mensaje. */
    this.params = params
  }

  static badRequest (message, details) { return new ApiError(400, 'BAD_REQUEST', message, details) }
  static unauthorized (message = 'Credenciales invalidas o ausentes') { return new ApiError(401, 'UNAUTHORIZED', message) }
  static forbidden (message = 'No tenes permisos para esta operacion') { return new ApiError(403, 'FORBIDDEN', message) }
  // 403 tambien, pero NO es "te falta un permiso": la sesion en si dejo de
  // valer. El panel lo discrimina por el `code` para cerrar la sesion y volver
  // al login con el motivo, en vez de mostrar un cartel de error como con
  // FORBIDDEN -- que es un no de esta operacion, no un no de esta cuenta.
  static accountSuspended (message = 'La cuenta esta suspendida') { return new ApiError(403, 'ACCOUNT_SUSPENDED', message) }
  // Hermano del anterior y separado a proposito: la cuenta existe y no esta
  // castigada, solo le falta un paso que el usuario PUEDE dar. El panel lo
  // discrimina para llevarlo a la pantalla de "revisá tu correo" con el boton de
  // reenvio, en vez del cartel de cuenta suspendida, que no ofrece salida y
  // manda a escribirle al soporte por algo que se resuelve solo.
  static emailNotVerified (message = 'Falta verificar el correo de la cuenta') { return new ApiError(403, 'EMAIL_NOT_VERIFIED', message) }
  static notFound (message = 'Recurso no encontrado') { return new ApiError(404, 'NOT_FOUND', message) }
  static conflict (message, details) { return new ApiError(409, 'CONFLICT', message, details) }
  // 402 y no 409: el pedido es valido y no choca con nada, lo que falta es
  // saldo. El frontend lo discrimina para ofrecer recargar en vez de mostrar
  // un error generico.
  static paymentRequired (message, details) { return new ApiError(402, 'INSUFFICIENT_CREDITS', message, details) }
  // 429 y no 403: el pedido esta bien y la cuenta puede hacerlo --- mas tarde.
  // Un 403 dice «vos no», que manda a revisar permisos o a escribirle al
  // soporte por algo que se destraba solo con el reloj. El `details` lleva
  // `libera_en` para que la pantalla pueda decir cuando.
  static tooManyRequests (message, details) { return new ApiError(429, 'TOO_MANY_REQUESTS', message, details) }

  // --- Las mismas, pero por clave del catalogo -----------------------------
  //
  // El `message` que se guarda es la clave: si por lo que sea el catalogo no la
  // tuviera, el cuerpo del error sale con algo identificable en vez de vacio.

  static badRequestKey (key, params, details) { return new ApiError(400, 'BAD_REQUEST', key, details, key, params) }
  static unauthorizedKey (key, params) { return new ApiError(401, 'UNAUTHORIZED', key, null, key, params) }
  static forbiddenKey (key, params) { return new ApiError(403, 'FORBIDDEN', key, null, key, params) }
  static accountSuspendedKey (key = 'errors.auth.suspended', params) { return new ApiError(403, 'ACCOUNT_SUSPENDED', key, null, key, params) }
  static emailNotVerifiedKey (key = 'errors.auth.emailNotVerified', params) { return new ApiError(403, 'EMAIL_NOT_VERIFIED', key, null, key, params) }
  static notFoundKey (key, params) { return new ApiError(404, 'NOT_FOUND', key, null, key, params) }
  static conflictKey (key, params, details) { return new ApiError(409, 'CONFLICT', key, details, key, params) }
  static paymentRequiredKey (key, params, details) { return new ApiError(402, 'INSUFFICIENT_CREDITS', key, details, key, params) }
}

module.exports = { ApiError }
