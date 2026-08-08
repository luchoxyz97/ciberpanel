'use strict'

/**
 * El precio de la IP publica dedicada pasa a ser configurable POR PLAN, con el
 * global de `billing_settings` como valor por defecto.
 *
 * La columna es NULLABLE y no `NOT NULL DEFAULT 0` porque **NULL y 0 no son lo
 * mismo**. NULL es "este plan no opina, cobra lo que diga el global" -y sigue al
 * global cuando se lo cambie-; 0 es una decision explicita: "en esta familia de
 * planes la IP va incluida". Con un default numerico las dos se leerian igual y
 * subir el global no alcanzaria a ningun plan, sin que nadie entienda por que.
 *
 * Ademas el global sube de 4 a 8 por mes. La escasez es real -son 17 IPv4 en
 * total y no se fabrican mas- y a 4 seguia siendo mas barata que el plan mas
 * chico, asi que se la pedia "por las dudas". A 8 la eleccion pasa a ser
 * deliberada, que es exactamente el efecto buscado ahora que el default es NAT.
 *
 * Cambiar el precio NO afecta a ninguna VM existente: cada una lleva su tarifa
 * congelada desde que se creo (`vms.hourly_rate`).
 */

const HORAS_MES = 730
const PRECIO_IP_MENSUAL = 8
const PRECIO_IP_MENSUAL_ANTERIOR = 4

exports.up = async function up (knex) {
  await knex.schema.alterTable('plans', (t) => {
    // Misma escala que `price_per_hour`, y por el mismo motivo: un plan de 5 por
    // mes son 0.006849 por hora, y con 4 decimales el redondeo se compone hora
    // tras hora.
    t.decimal('price_per_public_ip_hour', 12, 6).nullable()
  })

  await knex('billing_settings').where({ id: 1 }).update({
    price_per_public_ip_hour: Number((PRECIO_IP_MENSUAL / HORAS_MES).toFixed(6)),
    updated_at: knex.fn.now()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('plans', (t) => {
    t.dropColumn('price_per_public_ip_hour')
  })
  await knex('billing_settings').where({ id: 1 }).update({
    price_per_public_ip_hour: Number((PRECIO_IP_MENSUAL_ANTERIOR / HORAS_MES).toFixed(6)),
    updated_at: knex.fn.now()
  })
}
