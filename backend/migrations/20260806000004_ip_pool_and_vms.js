'use strict'

/**
 * Pool de IPs publicas y VMs.
 *
 * Modelo de red de esta fase: **IP publica dedicada**. Cada VM toma una /32 del
 * pool y la levanta directamente sobre el bridge `wanip`, con gateway 10.0.0.3
 * on-link y MTU 1400 (impuesto por el tunel WireGuard wg0). No hay NAT ni
 * port-forwarding todavia: eso llega en su propia migracion mas adelante.
 *
 * Las dos tablas se referencian mutuamente, por eso la FK de ip_pool ->  vms se
 * agrega recien despues de crear `vms`.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('ip_pool', (t) => {
    t.increments('id').primary()
    t.string('ip_address', 45).notNullable().unique()
    t.integer('prefix_len').unsigned().notNullable().defaultTo(32)
    t.string('gateway', 45).notNullable()
    t.integer('mtu').unsigned().notNullable().defaultTo(1400)
    t.enu('status', ['free', 'assigned', 'reserved'], { useNative: false })
      .notNullable().defaultTo('free')
    t.integer('assigned_vm_id').unsigned().nullable()
    t.string('notes', 255).nullable()
    t.timestamps(true, true)
    t.index('status')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('vms', (t) => {
    t.increments('id').primary()
    t.string('libvirt_uuid', 36).notNullable().unique()
    t.string('name', 64).notNullable().unique()
    t.integer('owner_user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('RESTRICT')
    t.integer('template_id').unsigned().nullable()
      .references('id').inTable('os_templates').onDelete('SET NULL')
    t.integer('vcpus').unsigned().notNullable()
    t.integer('memory_mb').unsigned().notNullable()
    t.integer('disk_gb').unsigned().notNullable()
    t.integer('ip_pool_id').unsigned().nullable()
      .references('id').inTable('ip_pool').onDelete('RESTRICT')
    t.string('mac_address', 17).nullable()
    t.string('bridge', 32).notNullable().defaultTo('wanip')
    // Suspension administrativa (motivos legales, falta de pago, etc.).
    // Es independiente del estado real de libvirt en `last_known_state`.
    t.boolean('admin_suspended').notNullable().defaultTo(false)
    t.string('suspend_reason', 255).nullable()
    t.integer('vnc_port').unsigned().nullable()
    // managed = 0 -> VM adoptada del host, el panel la muestra pero no la modifica.
    t.boolean('managed').notNullable().defaultTo(true)
    t.string('last_known_state', 32).nullable()
    t.timestamp('state_synced_at').nullable()
    t.timestamps(true, true)
    t.index('owner_user_id')
    t.index('managed')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.alterTable('ip_pool', (t) => {
    t.foreign('assigned_vm_id').references('id').inTable('vms').onDelete('SET NULL')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('ip_pool', (t) => {
    t.dropForeign('assigned_vm_id')
  })
  await knex.schema.dropTableIfExists('vms')
  await knex.schema.dropTableIfExists('ip_pool')
}
