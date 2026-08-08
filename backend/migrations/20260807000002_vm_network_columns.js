'use strict'

/**
 * Enlaza `vms` con su bridge (fuente de verdad en `network_bridges`) y agrega
 * la IP privada para VMs en modo NAT compartida.
 *
 * `bridge` (VARCHAR, ya existente desde la Fase 1) se mantiene como campo
 * denormalizado de solo lectura -sincronizado con `network_bridges.name` al
 * crear la VM- para no pagar un join en cada `GET /vms`.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.integer('network_bridge_id').unsigned().nullable()
      .references('id').inTable('network_bridges').onDelete('RESTRICT')
    t.string('private_ip', 45).nullable().unique()
    t.index('network_bridge_id')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropForeign('network_bridge_id')
    t.dropIndex('network_bridge_id')
    t.dropColumn('network_bridge_id')
    t.dropColumn('private_ip')
  })
}
