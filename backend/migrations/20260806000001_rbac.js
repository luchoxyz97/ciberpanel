'use strict'

/**
 * RBAC: roles, catalogo de permisos y su mapeo.
 * Los 3 roles del documento (superadmin / admin / user) se cargan por seed;
 * la tabla queda abierta por si aparecen roles nuevos.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('roles', (t) => {
    t.increments('id').primary()
    t.string('slug', 32).notNullable().unique()
    t.string('name', 64).notNullable()
    t.string('description', 255)
    // Jerarquia numerica: a mayor nivel, mas privilegios. Sirve para impedir
    // que un admin edite o cree usuarios de un rol igual o superior al suyo.
    t.integer('level').unsigned().notNullable().defaultTo(0)
    t.timestamps(true, true)
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('permissions', (t) => {
    t.increments('id').primary()
    t.string('slug', 64).notNullable().unique()
    t.string('description', 255)
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('role_permissions', (t) => {
    t.integer('role_id').unsigned().notNullable()
      .references('id').inTable('roles').onDelete('CASCADE')
    t.integer('permission_id').unsigned().notNullable()
      .references('id').inTable('permissions').onDelete('CASCADE')
    t.primary(['role_id', 'permission_id'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('role_permissions')
  await knex.schema.dropTableIfExists('permissions')
  await knex.schema.dropTableIfExists('roles')
}
