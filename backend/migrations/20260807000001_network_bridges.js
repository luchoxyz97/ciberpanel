'use strict'

/**
 * Catalogo de bridges de red, editable solo por Super Administrador.
 *
 * Reemplaza lo que hubiera sido un enum fijo `network_mode`: el modo de una VM
 * (IP publica dedicada vs NAT compartida) se deriva del `mode` del bridge que
 * tiene asignado, no de un valor hardcodeado en el codigo. Esto permite que un
 * Super Admin agregue mas adelante otro bridge (por ejemplo para el proyecto
 * futuro de acceso por WireGuard) sin tocar el motor de VMs ni el de red.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('network_bridges', (t) => {
    t.increments('id').primary()
    // Nombre real de la interfaz en el host (ej. 'wanip', 'vmlan').
    t.string('name', 32).notNullable().unique()
    t.enu('mode', ['dedicated_ip', 'nat_shared'], { useNative: false }).notNullable()
    // NULL en bridges dedicated_ip: usan /32 sueltos del ip_pool, no una subred propia.
    t.string('subnet_cidr', 45).nullable()
    t.string('gateway_ip', 45).notNullable()
    t.integer('mtu').unsigned().notNullable().defaultTo(1400)
    // Solo mode='nat_shared': IP publica reservada en ip_pool para el SNAT compartido.
    t.string('nat_gateway_ip', 45).nullable()
    t.boolean('is_default').notNullable().defaultTo(false)
    t.boolean('enabled').notNullable().defaultTo(true)
    t.string('notes', 255).nullable()
    t.timestamps(true, true)
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('network_bridges')
}
