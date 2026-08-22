'use strict'

/**
 * Codigos de tiempo: un texto que se canjea por minutos.
 *
 * ------------------------------------------------------------------------
 * SON MINUTOS CANJEABLES, Y ESO ES DELIBERADO
 * ------------------------------------------------------------------------
 *
 * Entran a `users.minutos`, que es el banco --- el mismo lugar donde cae lo que
 * alguien compra. O sea que se pueden canjear en la proxima maquina, hacen que
 * esa maquina sea PAGA (fila paga, presupuesto pago, con extension) y vuelven al
 * banco si la sesion se termina antes.
 *
 * Es una regalia de verdad, no un tramo gratis, y por eso no rompe la regla del
 * banco: lo que nunca acredita es una SESION gratis al terminarse, porque ahi el
 * agujero seria pedir una, cortarla al minuto dos y acumular. Un codigo lo emite
 * un administrador, tiene tope de usos y vence: no hay bucle que explotar.
 *
 * ------------------------------------------------------------------------
 * EL TOPE POR CUENTA LO HACE CUMPLIR LA BASE
 * ------------------------------------------------------------------------
 *
 * `use_index` numera los canjes de una misma cuenta sobre el mismo codigo, y el
 * UNIQUE `(codigo_id, user_id, use_index)` es lo que impide el canje numero N+1.
 * Comprobarlo con un `SELECT COUNT(*)` antes del `INSERT` deja una ventana entre
 * los dos, y dos pedidos simultaneos con el mismo codigo la cruzan --- que es
 * exactamente lo que alguien va a intentar cuando el codigo circule por
 * WhatsApp. Con el indice, la carrera la pierde la base y no el negocio.
 *
 * ------------------------------------------------------------------------
 * EL CANJE GUARDA UNA COPIA DEL TEXTO
 * ------------------------------------------------------------------------
 *
 * `codigo_texto` esta duplicado a proposito. El canje es un movimiento
 * historico: tiene que poder leerse ("¿de donde salieron estos 60 minutos?")
 * despues de que alguien borre el codigo. Con solo la FK, borrar la campaña
 * borraria el porque de cada acreditacion.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('codigos_de_tiempo', (t) => {
    t.increments('id')
    // Se guarda en MAYUSCULAS y se compara asi: quien lo tipea de un papel no
    // tiene por que acertar la caja. La normalizacion la hace el servicio.
    t.string('codigo', 32).notNullable().unique()
    t.integer('minutos').unsigned().notNullable()
    t.string('descripcion', 255).nullable()
      .comment('Para acordarse de que campaña era')
    // 0 = sin limite, en las dos. Es mas facil de escribir en un formulario que
    // un NULL, y no hay ninguna campaña de "cero usos".
    t.integer('max_usos').unsigned().notNullable().defaultTo(0)
    t.integer('max_usos_por_cuenta').unsigned().notNullable().defaultTo(1)
    t.timestamp('vence_at').nullable().comment('NULL = no vence')
    t.boolean('enabled').notNullable().defaultTo(true)
    t.timestamps(true, true)
  })

  await knex.schema.createTable('canjes_de_codigo', (t) => {
    t.increments('id')
    t.integer('codigo_id').unsigned().nullable()
    t.integer('user_id').unsigned().notNullable()
    t.integer('minutos').unsigned().notNullable()
    t.string('codigo_texto', 32).notNullable()
    t.integer('use_index').unsigned().notNullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())

    // `SET NULL` y no `CASCADE`: borrar un codigo no puede borrar la historia de
    // quien lo canjeo. `codigo_texto` sigue ahi para leerla.
    t.foreign('codigo_id').references('codigos_de_tiempo.id').onDelete('SET NULL')
    t.foreign('user_id').references('users.id').onDelete('CASCADE')
    t.unique(['codigo_id', 'user_id', 'use_index'], 'canje_unico_por_cuenta')
    t.index(['user_id'])
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('canjes_de_codigo')
  await knex.schema.dropTableIfExists('codigos_de_tiempo')
}
