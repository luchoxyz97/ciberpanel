'use strict'

/**
 * Se va la suspension administrativa de una VM.
 *
 * ------------------------------------------------------------------------
 * POR QUE
 * ------------------------------------------------------------------------
 *
 * Existia para la MORA: una VM sin saldo se apagaba y se trababa el encendido
 * hasta que el dueño recargara. En el ciber no puede haber mora --- no se
 * empieza a usar sin tiempo comprado ---, asi que ese caso, que era el 99% de
 * los usos, desaparecio con los creditos.
 *
 * Quedaba el otro: abuso, o una orden legal. Pero ahi tambien dejo de tener
 * sentido, y por dos razones concretas:
 *
 *  - **Una sesion dura minutos.** Terminarla es inmediato, libera el hierro y
 *    devuelve los minutos pagos que sobran. Suspenderla deja el qcow2 ocupando
 *    disco con una maquina que nadie puede prender.
 *  - **La palanca de verdad es la CUENTA.** Suspender la maquina de alguien que
 *    esta abusando no le impide pedir otra dos segundos despues; suspender la
 *    cuenta si. Esa suspension --- `users.status = 'suspended'` --- se queda.
 *
 * ------------------------------------------------------------------------
 * IRREVERSIBLE
 * ------------------------------------------------------------------------
 *
 * `down` lanza. Las columnas se pueden volver a crear, pero el motivo de cada
 * suspension --- que es el unico dato que valia --- no vuelve. Una migracion que
 * finge poder deshacer lo que no puede es peor que uno que avisa.
 */

exports.up = async function up (knex) {
  const tiene = await knex.schema.hasColumn('vms', 'admin_suspended')
  if (tiene) {
    await knex.schema.alterTable('vms', (t) => {
      t.dropColumn('admin_suspended')
      t.dropColumn('suspend_reason')
    })
  }

  // El permiso, con sus asignaciones. Dejarlo suelto no rompe nada, pero deja en
  // la pantalla de roles una casilla que no habilita nada.
  await knex('role_permissions')
    .whereIn('permission_id', knex('permissions').select('id').where('slug', 'vms.suspend'))
    .del()
  await knex('permissions').where('slug', 'vms.suspend').del()
}

exports.down = async function down () {
  throw new Error(
    'Irreversible: las columnas se recrean, pero el motivo de cada suspension no vuelve. ' +
    'Si de verdad hace falta, escribi una migracion nueva que las agregue.'
  )
}
