'use strict'

const { UNIDADES_DE_PERIODO } = require('../src/utils/schemas')

/**
 * En que unidad de tiempo se escribe y se muestra un precio en este panel.
 *
 * ------------------------------------------------------------------------
 * NO ES UN CAMBIO DE COMO SE COBRA
 * ------------------------------------------------------------------------
 *
 * El motor de cobro ya era correcto y no lo toca nadie: la tarifa se guarda POR
 * HORA y se cobra POR SEGUNDO -- `settleVm` prorratea los segundos transcurridos
 * (`services/billing.js`), el ciclo corre cada minuto y el total no depende de
 * esa cadencia. El panel SIEMPRE supo cobrar por minuto; lo que no sabia era
 * VENDERSE por minuto.
 *
 * "Por mes" no estaba en ninguna columna: era una multiplicacion por
 * `HORAS_MES = 730` repartida entre cuatro sitios del backend y once archivos
 * del frontend. Esta columna la reemplaza por una decision explicita.
 *
 * Cambiar esta unidad NO cambia ningun precio. Un plan que valia 10 por mes
 * sigue costando exactamente lo mismo por segundo; pasa a escribirse 0,0137 por
 * hora. La pantalla lo dice con todas las letras, porque sin ese aviso elegir
 * "hora" se lee como haber multiplicado la factura de todo el mundo por 730.
 *
 * ------------------------------------------------------------------------
 * POR QUE VIVE EN `billing_settings` Y NO EN `plans`
 * ------------------------------------------------------------------------
 *
 * Es la misma clase de decision que `currency_position`, que ya esta en esta
 * tabla: COMO SE ESCRIBE UN IMPORTE en este panel, no cuanto vale. Y es una
 * sola para todo el catalogo a proposito -- con una unidad por plan, dos planes
 * dejarian de poder compararse de un vistazo, que es justo para lo que sirve un
 * catalogo.
 *
 * El valor de fabrica es `month` y no `hour`: en una instalacion que ya existe,
 * migrar no tiene que mover una sola pantalla. Quien quiera vender por hora lo
 * elige.
 *
 * La lista de unidades sale de `utils/schemas.js` y no se escribe de nuevo: es
 * la misma que ya usan los presupuestos desde `20260809000005_presupuestos.js`,
 * y dos listas que se separan hacen que una unidad valida en un lado sea
 * invalida en el otro.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    // `useNative: false` -> ENUM de MySQL con CHECK, igual que `currency_position`
    // y `topup_mode`, que ya estan en esta misma tabla.
    t.enu('price_unit', UNIDADES_DE_PERIODO, { useNative: false })
      .notNullable().defaultTo('month')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    t.dropColumn('price_unit')
  })
}
