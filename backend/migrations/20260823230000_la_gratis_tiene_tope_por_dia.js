'use strict'

/**
 * Cuantas sesiones puede pedir una cuenta por dia, por clase.
 *
 * ------------------------------------------------------------------------
 * EL AGUJERO QUE TAPA
 * ------------------------------------------------------------------------
 *
 * La unica restriccion que habia sobre la sesion gratis era no tener otra
 * viva. O sea: se terminaba una y se pedia la siguiente. Con la sesion gratis
 * en sesenta minutos, eso es una computadora de 2 vCPU y 4 GB **gratis para
 * siempre, renovable cada hora**, y ya estaba pasando --- hay cuentas con seis
 * y cinco sesiones gratis en el historial ---.
 *
 * Nadie que descubra eso paga por la misma maquina. No es un abuso: es la
 * decision correcta de cualquiera que mire las dos opciones.
 *
 * ------------------------------------------------------------------------
 * POR QUE UNA COLUMNA Y NO UNA CONSTANTE
 * ------------------------------------------------------------------------
 *
 * Cuanto regalar es la perilla mas delicada del negocio --- de menos y nadie
 * prueba el producto, de mas y nadie lo compra --- y se va a mover varias
 * veces antes de encontrarle el punto. Una constante en el codigo obliga a un
 * deploy para cada intento.
 *
 * Va en la CLASE y no en un ajuste global porque la respuesta es distinta para
 * cada una: la gratis necesita tope y la paga no --- ahi el freno es el saldo,
 * que el cliente ya pago ---.
 *
 * `0` es sin limite, igual que el resto de los topes de la tabla, y es el valor
 * con el que arrancan las dos clases: esta migracion NO cambia la conducta de
 * nadie. Poner el numero es una decision que se toma en la pantalla de Topes,
 * mirando el uso real.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.integer('max_por_dia').unsigned().notNullable().defaultTo(0)
      .comment('Sesiones que una cuenta puede pedir por dia en esta clase. 0 = sin limite')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.dropColumn('max_por_dia')
  })
}
