'use strict'

/**
 * Error de aplicacion con codigo HTTP y un `code` estable que el frontend puede
 * discriminar sin parsear mensajes.
 */
class ApiError extends Error {
  constructor (status, code, message, details = null) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.details = details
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
}

module.exports = { ApiError }
