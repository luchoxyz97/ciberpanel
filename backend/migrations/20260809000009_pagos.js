'use strict'

/**
 * Recarga de saldo por el propio usuario, con pasarela de pago.
 *
 * ------------------------------------------------------------------------
 * `currency` Y `payment_currency` NO SON LO MISMO
 * ------------------------------------------------------------------------
 *
 * Y confundirlas es el error mas caro que se puede cometer en este archivo, asi
 * que va escrito primero:
 *
 *  - `billing_settings.currency` es una **etiqueta libre** que nombra la unidad
 *    interna del panel. Hoy dice `$` y antes decia `créditos`. No denomina nada:
 *    cambiarla no re-denomina un solo saldo, solo cambia como se escribe.
 *  - `payment_currency` es **plata de verdad**, la que cobra Mercado Pago. Un
 *    peso argentino es un peso argentino.
 *
 * El puente entre las dos es `credit_price`: cuantos pesos cuesta UN credito.
 * Con los precios de hoy un plan Basico son 5 creditos al mes, asi que con
 * `credit_price = 1200` ese plan sale $6.000 ARS mensuales.
 *
 * `credit_price = 0` deshabilita la compra aunque el token de Mercado Pago este
 * puesto: un precio en cero regalaria el saldo, y es el estado inicial.
 *
 * ------------------------------------------------------------------------
 * LA TABLA `payments`
 * ------------------------------------------------------------------------
 *
 * Un pago es una maquina de estados que arranca en el panel, se va a Mercado
 * Pago y vuelve por un canal distinto del que se fue (el webhook, no el
 * navegador). Necesita fila propia desde el primer momento: sin ella, cuando
 * llega el aviso no hay a que atarlo.
 *
 * Tres columnas merecen explicacion:
 *
 *  - **`credit_price` se congela en la fila.** Misma doctrina que
 *    `vms.hourly_rate` y `quotes.pricing_snapshot`: si la cotizacion cambia
 *    mientras alguien esta pagando, recibe los creditos que le prometio la
 *    pantalla y no los que salen del precio nuevo. Sin esto, subir el precio un
 *    martes a la tarde le entrega de menos a todo el que estaba en el checkout.
 *
 *  - **`UNIQUE(provider, external_id)`** es la mitad de la defensa contra el
 *    doble acreditamiento. Mercado Pago reintenta el mismo aviso -- es su
 *    comportamiento normal, no una falla--, y sin esto dos avisos simultaneos
 *    del mismo pago crean dos filas. La otra mitad es el `UPDATE` condicional
 *    de `routes/payments.js`, y hacen falta las dos: el UNIQUE acota las FILAS,
 *    el UPDATE acota las ACREDITACIONES.
 *
 *  - **`credit_transaction_id`** es la prueba de que se acredito, y una sola
 *    vez. Apunta al libro mayor, que es el unico lugar donde el saldo se mueve
 *    de verdad (`billing.record`). Si algun dia hay que auditar "¿este pago
 *    entro?", la respuesta es esta columna y no una suma.
 *
 * `payload` guarda la respuesta cruda de la pasarela. Es lo que permite
 * reconstruir que paso meses despues, cuando el panel de Mercado Pago ya no
 * muestra el detalle y el cliente reclama.
 *
 * NO hay tabla de paquetes: el monto es libre y sale de multiplicar creditos
 * por `credit_price`, con un piso y un techo configurables.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    t.decimal('credit_price', 12, 6).notNullable().defaultTo(0)
    t.string('payment_currency', 3).notNullable().defaultTo('ARS')
    t.decimal('min_topup_credits', 12, 6).notNullable().defaultTo(0)
    t.decimal('max_topup_credits', 12, 6).notNullable().defaultTo(0)
  })

  await knex.schema.createTable('payments', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
    t.string('provider', 16).notNullable()
    t.enu('status', ['pending', 'approved', 'rejected', 'cancelled', 'refunded', 'expired'], { useNative: false })
      .notNullable().defaultTo('pending')

    // Lo que recibe (unidad interna) y lo que paga (plata), con el precio que
    // los une congelado al momento de crear la intencion.
    t.decimal('credits', 12, 6).notNullable()
    t.decimal('amount', 14, 2).notNullable()
    t.string('currency', 3).notNullable()
    t.decimal('credit_price', 12, 6).notNullable()

    t.string('preference_id', 64).nullable()
    t.string('external_id', 64).nullable()
    t.integer('credit_transaction_id').unsigned().nullable()
    t.text('payload').nullable()
    t.timestamp('paid_at').nullable()
    t.timestamps(true, true)

    t.unique(['provider', 'external_id'])
    t.index(['user_id', 'id'])
    t.index('status')
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('payments')
  await knex.schema.alterTable('billing_settings', (t) => {
    t.dropColumn('credit_price')
    t.dropColumn('payment_currency')
    t.dropColumn('min_topup_credits')
    t.dropColumn('max_topup_credits')
  })
}
