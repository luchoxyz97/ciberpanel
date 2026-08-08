'use strict'

/**
 * Toggle de salida a internet, por VM. Booleano simple (no tabla): es 1:1,
 * aplica a cualquier bridge (dedicated_ip o nat_shared).
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.boolean('internet_egress').notNullable().defaultTo(true)
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('internet_egress')
  })
}
