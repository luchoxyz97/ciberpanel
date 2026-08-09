'use strict'

const { HORAS_POR_UNIDAD } = require('../src/utils/schemas')

/**
 * `quotes.period_hours` necesita mas decimales de los que tenia.
 *
 * Nacio como `decimal(14,4)`, que alcanza de sobra para meses y años pero **no
 * para las unidades chicas**: una hora tiene 60 minutos, asi que un presupuesto
 * de UN MINUTO vale `1/60 = 0,0166666...` horas y la columna lo guardaba como
 * `0,0167`.
 *
 * El sintoma no es un redondeo cosmetico, es un documento que no cierra. El
 * total del presupuesto se calcula al guardarlo, con el valor exacto; pero el
 * informe de un presupuesto YA GUARDADO se rearma multiplicando la tarifa
 * congelada de cada item por este `period_hours`. Con el valor redondeado, cada
 * linea daba `0,000412` y el total seguia diciendo `0,000411`: **las lineas no
 * sumaban el total**, que es exactamente lo que nadie quiere ver en un papel que
 * se le manda a un cliente.
 *
 * `decimal(18,10)` deja ocho digitos enteros -- de sobra para el techo de
 * 1000 años = 8.760.000 horas-- y diez decimales, con lo que el error de
 * `1/60` baja a 3e-11: invisible contra los seis decimales en los que se cobra.
 *
 * El backfill recalcula las filas existentes desde su unidad y su cantidad. No
 * es reescribir el documento: es ponerle el valor que de verdad se uso para
 * calcular sus totales, que es el que la columna deberia haber guardado.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('quotes', (t) => {
    t.decimal('period_hours', 18, 10).notNullable().alter()
  })

  for (const [unidad, horas] of Object.entries(HORAS_POR_UNIDAD)) {
    await knex('quotes')
      .where({ period_unit: unidad })
      .update({ period_hours: knex.raw('period_count * ?', [horas]) })
  }
}

exports.down = async function down (knex) {
  // Volver a 4 decimales reintroduce el redondeo, que es el punto de la
  // migracion; se acepta porque `down` tiene que devolver el esquema anterior,
  // no protegerlo.
  await knex.schema.alterTable('quotes', (t) => {
    t.decimal('period_hours', 14, 4).notNullable().alter()
  })
}
