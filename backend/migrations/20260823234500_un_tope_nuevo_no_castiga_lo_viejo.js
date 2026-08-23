'use strict'

/**
 * Desde cuando cuenta el tope diario.
 *
 * ------------------------------------------------------------------------
 * EL PROBLEMA QUE APARECIO AL PRENDERLO
 * ------------------------------------------------------------------------
 *
 * `max_por_dia` mira una ventana movil de 24 horas. Al ponerle «2» a la clase
 * gratis, esa ventana ya venia llena: tres cuentas reales --- dos de clientes
 * --- quedaron pasadas de cupo en el mismo instante, por sesiones que habian
 * pedido cuando el limite NO EXISTIA.
 *
 * O sea que el primer efecto visible de la regla no fue frenar el abuso: fue
 * cerrarle la puerta a gente que no habia hecho nada mal. Eso no es un limite,
 * es una multa retroactiva --- y encima invisible, porque el cartel dice «ya
 * usaste tus 2 sesiones de hoy» a alguien que nunca supo que habia dos ---.
 *
 * ------------------------------------------------------------------------
 * QUE HACE ESTA COLUMNA
 * ------------------------------------------------------------------------
 *
 * Guarda el momento en que el tope se encendio o se cambio. La cuenta arranca
 * ahi y no antes: la ventana efectiva es la mas corta entre «las ultimas 24
 * horas» y «desde que existe la regla».
 *
 * A las 24 horas de encenderlo las dos coinciden y la columna deja de tener
 * efecto, para siempre --- salvo que alguien vuelva a mover el numero, que es
 * exactamente cuando hace falta de nuevo ---.
 *
 * Mover el tope tambien perdona lo corrido del dia. Es deliberado: quien
 * administra esta calibrando, y que probar un numero distinto deje clientes
 * trabados por arrastre convierte la perilla en algo que da miedo tocar.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.datetime('max_por_dia_desde').nullable()
      .comment('Desde cuando cuenta el tope diario. NULL = sin tope o ya pasaron 24 h')
  })
  // El tope de la gratis se encendio a mano antes de que existiera esta
  // columna, asi que se sella ahora: nadie arrastra lo de antes.
  await knex('clases_de_servicio').where('max_por_dia', '>', 0)
    .update({ max_por_dia_desde: knex.fn.now() })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.dropColumn('max_por_dia_desde')
  })
}
