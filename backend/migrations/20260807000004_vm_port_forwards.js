'use strict'

/**
 * Port-forwarding solo tiene sentido para VMs con IP publica dedicada (ver
 * networkEngine.js): una VM en NAT compartida no puede recibir trafico
 * entrante dirigido, comparte la IP de salida con todas las demas. Esa
 * validacion se hace en el service/ruta, no aca -no hay forma limpia de
 * expresarla como constraint cruzando `vms` -> `network_bridges` en MySQL.
 *
 * `kind`: 'system' son los forwards de SSH/RDP ofuscados generados
 * automaticamente al aprovisionar; 'user' son los que pide el dueno de la VM.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('vm_port_forwards', (t) => {
    t.increments('id').primary()
    t.integer('vm_id').unsigned().notNullable()
      .references('id').inTable('vms').onDelete('CASCADE')
    t.integer('public_port').unsigned().notNullable()
    t.integer('private_port').unsigned().notNullable()
    t.enu('protocol', ['tcp', 'udp'], { useNative: false }).notNullable().defaultTo('tcp')
    t.enu('kind', ['user', 'system'], { useNative: false }).notNullable().defaultTo('user')
    t.string('label', 64).nullable()
    t.boolean('enabled').notNullable().defaultTo(true)
    t.timestamps(true, true)
    t.unique(['vm_id', 'private_port', 'protocol'])
    t.index(['public_port', 'protocol'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('vm_port_forwards')
}
