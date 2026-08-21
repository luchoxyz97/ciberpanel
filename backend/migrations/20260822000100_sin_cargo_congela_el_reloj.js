'use strict'

/**
 * «Sin cargo»: un interruptor que CONGELA el vencimiento sin borrarlo.
 *
 * ------------------------------------------------------------------------
 * PARA QUE
 * ------------------------------------------------------------------------
 *
 * Para poder regalarle tiempo indefinido a alguien --- alguien que trae gente,
 * una prueba larga, un acuerdo --- y poder DESHACERLO despues sin haber perdido
 * el dato original. Prendido, la sesion no vence; apagado, vuelve la fecha real
 * y el barrido hace lo que corresponda, incluido borrarla si ya paso.
 *
 * ------------------------------------------------------------------------
 * POR QUE UNA MARCA Y NO PONER `vence_at` EN NULL
 * ------------------------------------------------------------------------
 *
 * Vaciar la fecha era lo obvio y es exactamente lo que no sirve: sacar el
 * beneficio despues obligaria a inventar una fecha nueva, porque la que habia se
 * perdio. La marca deja las dos cosas separadas --- cuando vence, y si ese
 * vencimiento se aplica ---, y volver atras es apagar un interruptor.
 *
 * Se guarda ademas QUIEN lo concedio y CUANDO. No es burocracia: un beneficio
 * indefinido que aparece en una cuenta y nadie recuerda haber dado es
 * exactamente el tipo de cosa que hay que poder rastrear, y la bitacora sola no
 * alcanza cuando lo que se pregunta es "¿esta cuenta tiene algo raro AHORA?".
 *
 * `vms.billing_exempt` ya existia y significa otra cosa: que una VM de trabajo
 * --- creada desde el panel, no de una sesion --- no consume del presupuesto.
 * Esto es del reloj de una sesion, y por eso vive en `sesiones`.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('sesiones', (t) => {
    t.boolean('sin_cargo').notNullable().defaultTo(false)
      .comment('El reloj esta congelado: no vence hasta que se apague esta marca')
    t.integer('sin_cargo_por').unsigned().nullable()
      .comment('Quien lo concedio')
    t.timestamp('sin_cargo_desde').nullable()
      .comment('Cuando se concedio')
    t.string('sin_cargo_motivo', 255).nullable()
    t.foreign('sin_cargo_por').references('users.id').onDelete('SET NULL')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('sesiones', (t) => {
    t.dropForeign('sin_cargo_por')
    t.dropColumn('sin_cargo')
    t.dropColumn('sin_cargo_por')
    t.dropColumn('sin_cargo_desde')
    t.dropColumn('sin_cargo_motivo')
  })
}
