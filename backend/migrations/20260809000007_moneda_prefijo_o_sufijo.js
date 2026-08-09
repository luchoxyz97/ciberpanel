'use strict'

/**
 * Dónde va el símbolo de la moneda.
 *
 * `billing_settings.currency` es una **etiqueta libre**, no un código ISO: hoy
 * puede decir «créditos» y mañana «$» o «USD». Y ahí está el problema que
 * resuelve esta columna: «créditos» va detrás del número (`305,00 créditos`)
 * pero `$` va delante (`$ 305,00`). Con una sola forma, cualquiera de las dos
 * configuraciones se lee mal.
 *
 * No se deduce del contenido de `currency` -- del estilo «si mide un carácter es
 * un símbolo, ponelo adelante»-- porque adivinar acierta hasta que no: `€` va
 * detrás en la mayor parte de Europa, y `AR$` mide tres. Es una decisión de
 * quien administra el panel, y por eso es un campo.
 *
 * El default es `suffix` porque es exactamente lo que el panel hacía hasta hoy:
 * una migración no puede cambiarle el aspecto a las pantallas de nadie.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    t.enu('currency_position', ['prefix', 'suffix'], { useNative: false })
      .notNullable().defaultTo('suffix')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    t.dropColumn('currency_position')
  })
}
