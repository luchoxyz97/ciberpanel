'use strict'

const { PERMISSIONS, ROLES } = require('../src/config/rbac')

/**
 * Carga los 3 roles y el catalogo de permisos definidos en src/config/rbac.js.
 * Es idempotente: reejecutarlo resincroniza los permisos de cada rol con el
 * catalogo, sin tocar los usuarios ya asignados a esos roles.
 */
exports.seed = async function seed (knex) {
  for (const [slug, description] of Object.entries(PERMISSIONS)) {
    await knex('permissions').insert({ slug, description }).onConflict('slug').merge(['description'])
  }

  for (const role of ROLES) {
    await knex('roles')
      .insert({ slug: role.slug, name: role.name, description: role.description, level: role.level })
      .onConflict('slug').merge(['name', 'description', 'level'])
  }

  const roleIds = Object.fromEntries((await knex('roles').select('id', 'slug')).map(r => [r.slug, r.id]))
  const permIds = Object.fromEntries((await knex('permissions').select('id', 'slug')).map(p => [p.slug, p.id]))

  for (const role of ROLES) {
    const roleId = roleIds[role.slug]
    await knex('role_permissions').where({ role_id: roleId }).del()
    const rows = role.permissions.map(slug => ({ role_id: roleId, permission_id: permIds[slug] }))
    if (rows.length) await knex('role_permissions').insert(rows)
  }

  // Purga de permisos que salieron del catalogo. Va DESPUES de reasignar
  // `role_permissions`, que a esta altura ya no los referencia, asi que el
  // borrado no choca con la FK. Sin esto quedan permisos huerfanos que
  // /permissions sigue publicando y la UI sigue ofreciendo.
  //
  // El otro lado de esta purga, que muerde: un permiso que una ruta USA pero que
  // no esta declarado en `config/rbac.js` desaparece de la tabla en la proxima
  // corrida, y desde ahi `authorizeAny` le devuelve 403 a todo el mundo, sin
  // ningun error que lo explique. Declarar el slug es parte de agregar el
  // endpoint, no un tramite posterior. (Los `vms.reinstall.*` ya pasaron por
  // aca una vez, al sacarse la reinstalacion del producto; volvieron el
  // 2026-08-09 cuando se reimplemento.)
  const stale = await knex('permissions').whereNotIn('slug', Object.keys(PERMISSIONS)).pluck('slug')
  if (stale.length) {
    await knex('permissions').whereIn('slug', stale).del()
    console.log(`[seed] permisos obsoletos eliminados: ${stale.join(', ')}`)
  }

  console.log(`[seed] roles: ${ROLES.length} | permisos: ${Object.keys(PERMISSIONS).length}`)
}
