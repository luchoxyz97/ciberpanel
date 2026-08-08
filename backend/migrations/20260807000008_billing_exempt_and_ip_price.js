'use strict'

/**
 * Dos cambios de facturacion:
 *
 * 1. `vms.billing_exempt` — VMs sin cargo, para la infraestructura propia. Hasta
 *    ahora la unica forma de tener una VM gratis era dejarle `hourly_rate = 0`
 *    a mano, que funciona pero no deja constancia de que fue una decision: un
 *    resize se lo pisaba sin avisar y nadie podia distinguirlo de un error de
 *    carga. Con la columna, la exencion es explicita, sobrevive a los cambios de
 *    tamano y se puede mostrar en el panel.
 *
 * 2. La IP publica dedicada pasa a valer 4 por mes en vez de 1. Es un recurso
 *    escaso de verdad -no se fabrican IPv4 nuevas- y el precio viejo la dejaba
 *    por debajo del 20% del plan mas barato. Referencia: los proveedores
 *    grandes cobran del orden de 3 a 4 por mes por una IPv4 publica.
 *
 * Cambiar el precio NO afecta a ninguna VM existente: cada una lleva su tarifa
 * congelada desde que se creo (`vms.hourly_rate`).
 */

const HORAS_MES = 730
const PRECIO_IP_MENSUAL = 4

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.boolean('billing_exempt').notNullable().defaultTo(false)
  })

  // Las VMs que ya existian en el host quedaron en tarifa 0 al migrar a
  // creditos. Eso era exactamente una exencion, solo que sin nombre: se la
  // ponemos, asi dejan de parecer un olvido y no se les cobra por accidente al
  // redimensionarlas.
  await knex('vms').where({ hourly_rate: 0 }).update({ billing_exempt: true })

  await knex('billing_settings').where({ id: 1 }).update({
    price_per_public_ip_hour: Number((PRECIO_IP_MENSUAL / HORAS_MES).toFixed(6)),
    updated_at: knex.fn.now()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('billing_exempt')
  })
  await knex('billing_settings').where({ id: 1 }).update({
    price_per_public_ip_hour: Number((1 / HORAS_MES).toFixed(6))
  })
}
