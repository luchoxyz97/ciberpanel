'use strict'

/**
 * La recarga manual es un RESPALDO, no una opcion paralela.
 *
 * El enum nacio con tres valores y `both` significaba "ofrecer las dos a la
 * vez". Estaba mal: si la pasarela funciona, ofrecer ademas "pedila por ticket"
 * le da al usuario una via mas lenta para lo mismo, y a quien atiende, tickets
 * que no hacian falta. El camino manual existe para cuando NO hay pasarela.
 *
 * Ahora son dos valores y la disponibilidad del manual se DERIVA:
 *
 *   gateway  cobrar por pasarela. Si ademas esta configurada y tiene precio, se
 *            ofrece solo eso. Si le falta el token o el precio, aparece el
 *            manual como respaldo -- que es exactamente el caso "no hay metodo
 *            de pago".
 *   manual   no cobrar por pasarela. Se ofrece solo el camino manual.
 *
 * O sea que el manual aparece si y solo si la pasarela NO esta disponible, por
 * el motivo que sea. Deja de ser una tercera combinacion que alguien tiene que
 * elegir bien.
 *
 * `both` se convierte en `gateway`: es lo que significaba para una instalacion
 * que tenia la pasarela andando, y para una que no la tenia el resultado es el
 * mismo -- el manual aparece igual, porque ahora se deriva.
 */

exports.up = async function up (knex) {
  await knex('billing_settings').where({ topup_mode: 'both' }).update({ topup_mode: 'gateway' })
  await knex.schema.alterTable('billing_settings', (t) => {
    t.enu('topup_mode', ['gateway', 'manual'], { useNative: false })
      .notNullable().defaultTo('gateway').alter()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    t.enu('topup_mode', ['gateway', 'manual', 'both'], { useNative: false })
      .notNullable().defaultTo('both').alter()
  })
}
