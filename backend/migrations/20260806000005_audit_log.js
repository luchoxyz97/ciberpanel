'use strict'

/**
 * Bitacora de acciones. Se escribe desde el middleware de auditoria en toda
 * operacion que modifica estado (POST/PATCH/PUT/DELETE y acciones sobre VMs).
 * `actor_user_id` queda en NULL si el usuario se borra, para no perder el rastro.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('audit_log', (t) => {
    t.bigIncrements('id').primary()
    t.integer('actor_user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    t.string('action', 64).notNullable()
    t.string('target_type', 32).nullable()
    t.string('target_id', 64).nullable()
    t.json('details').nullable()
    t.string('source_ip', 45).nullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.index(['target_type', 'target_id'])
    t.index('created_at')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('audit_log')
}
