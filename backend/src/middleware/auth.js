'use strict'

const tokens = require('../services/tokens')
const userContext = require('../services/userContext')
const { ApiError } = require('../utils/errors')

/**
 * Valida el access token y carga el usuario con su rol y permisos efectivos en
 * `req.user`. El usuario se lee de la base en cada request para que un cambio
 * de rol o una suspension tengan efecto sin esperar a que expire el JWT; los
 * permisos del rol salen de un cache de cinco minutos (ver `userContext`).
 */
async function authenticate (req, res, next) {
  try {
    const header = req.get('authorization') || ''
    const [scheme, token] = header.split(' ')
    if (scheme !== 'Bearer' || !token) throw ApiError.unauthorizedKey('errors.auth.missingHeader')

    let payload
    try {
      payload = tokens.verifyAccessToken(token)
    } catch (err) {
      throw ApiError.unauthorizedKey(err.name === 'TokenExpiredError' ? 'errors.auth.tokenExpired' : 'errors.auth.tokenInvalid')
    }

    const user = await userContext.loadUserWithPermissions(payload.sub)

    if (!user) throw ApiError.unauthorizedKey('errors.auth.userGone')
    // El orden importa: `pending` es un caso de `!== 'active'`, asi que si el
    // chequeo generico fuera primero, una cuenta sin verificar recibiria
    // "cuenta suspendida" -- un mensaje que no tiene nada que ver y que la manda
    // a escribirle al soporte por algo que se arregla sola desde su buzon.
    if (user.status === 'pending') throw ApiError.emailNotVerifiedKey()
    if (user.status !== 'active') throw ApiError.accountSuspendedKey()

    req.user = user
    next()
  } catch (err) {
    next(err)
  }
}

/** Exige TODOS los permisos indicados. */
function authorize (...required) {
  return (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized())
    const faltantes = required.filter(p => !req.user.permissions.includes(p))
    if (faltantes.length) {
      return next(ApiError.forbidden(`Faltan permisos: ${faltantes.join(', ')}`))
    }
    next()
  }
}

/** Exige AL MENOS UNO de los permisos indicados (ej. `vms.read.own` o `vms.read.all`). */
function authorizeAny (...options) {
  return (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized())
    if (options.some(p => req.user.permissions.includes(p))) return next()
    next(ApiError.forbidden(`Se requiere alguno de estos permisos: ${options.join(', ')}`))
  }
}

function hasPermission (user, slug) {
  return Boolean(user && user.permissions && user.permissions.includes(slug))
}

module.exports = { authenticate, authorize, authorizeAny, hasPermission }
