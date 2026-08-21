'use strict'

/**
 * Lo que se vende: bloques de tiempo.
 *
 * ------------------------------------------------------------------------
 * POR QUE UNA TABLA NUEVA Y NO `plans`
 * ------------------------------------------------------------------------
 *
 * `plans` describe UNA MAQUINA: vCPU, memoria, disco, precio por hora. Un bloque
 * de tiempo describe UNA COMPRA: cuantos minutos y cuanto salen. Reusar aquella
 * obligaria a que un bloque de "1 hora" tenga una columna `vcpus` que no
 * significa nada, y una columna que no significa nada es una que alguien
 * completa mal.
 *
 * Las dos conviven y no se pisan: `plans` sigue diciendo COMO ES la maquina que
 * entrega el ciber, `bloques_de_tiempo` dice QUE COMPRA el cliente.
 *
 * ------------------------------------------------------------------------
 * EL MINUTO MAS BARATO CUANTO MAS GRANDE EL BLOQUE
 * ------------------------------------------------------------------------
 *
 * El precio va por bloque y no por minuto justamente para poder hacer eso: tres
 * horas tienen que salir menos que tres veces una hora, o no hay ningun motivo
 * para comprar el bloque grande. `precio` es el total; el precio por minuto es
 * una division que hace la pantalla, no un dato que se guarda -- guardarlo seria
 * una segunda fuente de la misma verdad.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('bloques_de_tiempo', (t) => {
    t.increments('id').primary()
    t.string('nombre', 80).notNullable()
    t.integer('minutos').unsigned().notNullable()
    t.decimal('precio', 12, 2).notNullable()
    t.boolean('enabled').notNullable().defaultTo(true)
    t.integer('sort_order').notNullable().defaultTo(0)
    t.timestamps(true, true)
  })

  // Precios de arranque, deliberadamente redondos y con el minuto bajando: son
  // para que el sistema funcione de punta a punta, no una decision comercial.
  // Se cambian desde el panel sin tocar codigo, que es el punto de la tabla.
  await knex('bloques_de_tiempo').insert([
    { nombre: '30 minutos', minutos: 30, precio: 500, sort_order: 1 },
    { nombre: '1 hora', minutos: 60, precio: 900, sort_order: 2 },
    { nombre: '3 horas', minutos: 180, precio: 2200, sort_order: 3 }
  ])

  // De que bloque salio un pago. Nullable porque los pagos viejos --- y
  // cualquier acreditacion a mano de un administrador --- no tienen ninguno.
  await knex.schema.alterTable('payments', (t) => {
    t.integer('bloque_id').unsigned().nullable().references('id').inTable('bloques_de_tiempo')
    t.integer('minutos').unsigned().nullable()
      .comment('Los minutos que acredita este pago. Se congelan al crear: si el bloque cambia de precio despues, lo comprado no cambia.')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('payments', (t) => {
    t.dropForeign(['bloque_id'])
    t.dropColumn('bloque_id')
    t.dropColumn('minutos')
  })
  await knex.schema.dropTableIfExists('bloques_de_tiempo')
}
