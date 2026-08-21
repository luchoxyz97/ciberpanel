'use strict'

/**
 * Usuarios, sus cuotas de recursos y los refresh tokens de sesion.
 * `credits` queda preparado para el modelo pay-as-you-go de iteraciones futuras
 * (seccion 4.2 de cibercp.md); hoy no se consume.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('users', (t) => {
    t.increments('id').primary()
    t.string('email', 190).notNullable().unique()
    t.string('password_hash', 255).notNullable()
    t.string('full_name', 128).notNullable()
    t.integer('role_id').unsigned().notNullable()
      .references('id').inTable('roles').onDelete('RESTRICT')
    t.enu('status', ['active', 'suspended'], { useNative: false }).notNullable().defaultTo('active')
    t.decimal('credits', 12, 4).notNullable().defaultTo(0)
    t.timestamp('last_login_at').nullable()
    t.timestamps(true, true)
    t.index('role_id')
    t.index('status')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('user_quotas', (t) => {
    t.integer('user_id').unsigned().primary()
      .references('id').inTable('users').onDelete('CASCADE')
    t.integer('max_vcpus').unsigned().notNullable().defaultTo(0)
    t.integer('max_memory_mb').unsigned().notNullable().defaultTo(0)
    t.integer('max_disk_gb').unsigned().notNullable().defaultTo(0)
    t.integer('max_vms').unsigned().notNullable().defaultTo(0)
    t.timestamps(true, true)
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('refresh_tokens', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    // Se guarda el sha256 del token, nunca el token en claro.
    t.string('token_hash', 64).notNullable().unique()
    t.timestamp('expires_at').notNullable()
    t.timestamp('revoked_at').nullable()
    t.string('user_agent', 255).nullable()
    t.string('source_ip', 45).nullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.index(['user_id', 'expires_at'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('refresh_tokens')
  await knex.schema.dropTableIfExists('user_quotas')
  await knex.schema.dropTableIfExists('users')
}
