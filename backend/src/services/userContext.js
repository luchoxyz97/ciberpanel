'use strict'

const db = require('../db/knex')

/**
 * Cargar un usuario con su rol y sus permisos efectivos.
 *
 * Existe porque la misma consulta estaba escrita en tres lugares -- el
 * middleware de autenticacion, la ruta de login y el canje de tickets de
 * consola -- y porque el upgrade de WebSocket **no pasa por Express**: necesita
 * poder preguntar "¿este usuario sigue activo y sigue pudiendo?" sin un
 * `req`.
 */

/**
 * Los permisos de un rol, cacheados en memoria.
 *
 * Se leian de la base en CADA request autenticado (hasta 44 filas para un
 * superadmin), y son, en la practica, inmutables en caliente: ninguna ruta
 * escribe `role_permissions` -- `/roles` solo tiene dos GET y la tabla se puebla
 * desde un seed, o sea que cambiarlos implica reiniciar el despliegue.
 *
 * El TTL igual esta, y es corto, porque "ninguna ruta lo escribe hoy" es una
 * afirmacion sobre el codigo de hoy: si manana alguien agrega un ABM de
 * permisos y se olvida de invalidar, el cache se cura solo en cinco minutos en
 * vez de quedar mintiendo hasta el proximo reinicio.
 */
const PERMS_TTL_MS = 5 * 60_000
const permsCache = new Map()

async function permissionsForRole (roleId) {
  const hit = permsCache.get(roleId)
  if (hit && hit.expiresAt > Date.now()) return hit.perms

  const perms = await db('role_permissions')
    .join('permissions', 'permissions.id', 'role_permissions.permission_id')
    .where('role_permissions.role_id', roleId)
    .pluck('permissions.slug')

  permsCache.set(roleId, { perms, expiresAt: Date.now() + PERMS_TTL_MS })
  return perms
}

/** Para los tests y para cualquier ruta que algun dia escriba `role_permissions`. */
function invalidatePermissions () {
  permsCache.clear()
}

/**
 * Lo que `authenticate` relee de la base en CADA request.
 *
 * Las preferencias (`locale`, `theme`, `avatar_key`) entran acá porque
 * `GET /auth/me` las devuelve y el panel las necesita para pintar. Son tres
 * columnas cortas; el blob de la foto vive en otra tabla justamente para que
 * este camino caliente no lo arrastre.
 *
 * OJO al agregar un campo del usuario: hay que sumarlo TAMBIEN en
 * `routes/auth.js` (`loadUserForAuth` y `publicUser`) y en `sameUser()` del
 * store del frontend. Si falta en cualquiera de los tres, el campo llega
 * `undefined` y no falla nada -- simplemente el panel no se entera.
 */
const USER_COLUMNS = [
  'users.id', 'users.email', 'users.full_name', 'users.status', 'users.minutos',
  'users.locale', 'users.theme', 'users.avatar_key',
  'users.role_id', 'roles.slug as role_slug', 'roles.name as role_name', 'roles.level as role_level'
]

/**
 * El usuario con sus permisos, fresco de la base. `null` si ya no existe.
 *
 * El estado (`status`) y el saldo se leen siempre: cambian solos -- el ciclo de
 * cobro toca el saldo cada minuto -- y son justamente lo que no puede quedar
 * congelado en el token.
 */
async function loadUserWithPermissions (userId) {
  const user = await db('users')
    .join('roles', 'roles.id', 'users.role_id')
    .where('users.id', userId)
    .select(USER_COLUMNS)
    .first()

  if (!user) return null
  user.permissions = await permissionsForRole(user.role_id)
  return user
}

module.exports = { loadUserWithPermissions, permissionsForRole, invalidatePermissions, USER_COLUMNS }
