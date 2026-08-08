'use strict'

/**
 * Fila unica de configuracion global de red. Hoy solo guarda si ya se
 * ejecuto el "cutover" a deny-by-default (ver docs/runbook-network.md):
 * mientras `cutover_active = false`, el motor de reglas SOLO genera DNAT de
 * puertos + SNAT de NAT compartida + bloqueo de egress -nunca reglas de
 * deny-by-default entrante, que romperian servicios expuestos hoy sin
 * filtro en las VMs de produccion. El cutover es una operacion manual,
 * deliberada, vía `POST /api/network/cutover` (superadmin), no un efecto
 * secundario de desplegar este motor.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('network_settings', (t) => {
    t.increments('id').primary()
    t.boolean('cutover_active').notNullable().defaultTo(false)
    t.timestamp('cutover_at').nullable()
    t.timestamps(true, true)
  })
  await knex('network_settings').insert({ id: 1, cutover_active: false })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('network_settings')
}
