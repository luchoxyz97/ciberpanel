'use strict'

/**
 * Una maquina del panel tambien puede tener fecha de vencimiento.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACIA FALTA
 * ------------------------------------------------------------------------
 *
 * El reloj vivia SOLO en `sesiones`: una maquina creada desde el panel --- las de
 * trabajo, las que un administrador le arma a alguien --- no vencia nunca. Con eso,
 * el interruptor «sin cargo» no tenia nada que congelar en esas maquinas y no
 * aparecia siquiera, que es exactamente lo que se vio al abrir «Editar».
 *
 * Ahora el vencimiento es de la MAQUINA y las dos columnas hacen el mismo par
 * que en `sesiones`:
 *
 *   `expira_at`   cuando deja de andar. NULL = no vence, que es el default y lo
 *                 que tenian todas hasta hoy.
 *   `sin_cargo`   el vencimiento no se aplica. La fecha sigue guardada.
 *
 * Separadas y no una sola: poner `expira_at` en NULL para regalar tiempo pierde
 * la fecha original, y sacar el regalo obligaria a inventar una nueva. Con las
 * dos, quitar el beneficio devuelve exactamente lo que habia.
 *
 * ------------------------------------------------------------------------
 * QUE PASA AL VENCER
 * ------------------------------------------------------------------------
 *
 * **Se apaga, no se borra.** Es una decision y conviene decirla: una sesion del
 * ciber SI se destruye al vencer --- es efimera por definicion y hay alguien en la
 * cola esperando ese lugar ---, pero una maquina del panel tiene el trabajo de
 * alguien adentro y borrarla sola, en una fecha, sin nadie mirando, es
 * irreversible. Se apaga, queda dicho en la ficha, y borrarla sigue siendo un
 * acto explicito con el nombre tipeado.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.timestamp('expira_at').nullable()
      .comment('Cuando deja de andar. NULL = no vence')
    t.boolean('sin_cargo').notNullable().defaultTo(false)
      .comment('El vencimiento no se aplica. `expira_at` sigue guardado')
    t.integer('sin_cargo_por').unsigned().nullable()
    t.timestamp('sin_cargo_desde').nullable()
    t.string('sin_cargo_motivo', 255).nullable()
    t.foreign('sin_cargo_por').references('users.id').onDelete('SET NULL')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropForeign('sin_cargo_por')
    t.dropColumn('expira_at')
    t.dropColumn('sin_cargo')
    t.dropColumn('sin_cargo_por')
    t.dropColumn('sin_cargo_desde')
    t.dropColumn('sin_cargo_motivo')
  })
}
