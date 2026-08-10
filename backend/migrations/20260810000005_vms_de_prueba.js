'use strict'

/**
 * VMs de prueba: las que nacieron en una cuenta trial se borran solas cuando esa
 * cuenta se queda sin saldo.
 *
 * ------------------------------------------------------------------------
 * POR QUE EL DISPARADOR ES LA SUSPENSION Y NO UN RELOJ
 * ------------------------------------------------------------------------
 *
 * La primera version de esta idea era un plazo fijo: borrar toda VM de prueba a
 * las X horas de creada. Es peor por dos motivos. El plazo es arbitrario --una VM
 * de veinte horas con saldo esta EN USO, y borrarla es romperle el servicio a
 * alguien que estaba probando en serio-- y ademas obliga a inventar un
 * vencimiento propio cuando el panel ya tiene uno que dice exactamente lo que
 * queremos decir.
 *
 * Ese vencimiento es `suspendForDebt`. Una cuenta trial que se quedo sin creditos
 * es, por definicion, una prueba TERMINADA: sus VMs ya estan apagadas por el
 * sistema y no van a volver salvo que alguien pague. Colgarse de ahi hace que el
 * borrado llegue siempre en el momento correcto sin que nadie elija un numero.
 *
 * ------------------------------------------------------------------------
 * `created_by_trial` NO ES `users.is_trial`, Y ESA ES LA PARTE DELICADA
 * ------------------------------------------------------------------------
 *
 * Se marca la VM y no se consulta la cuenta al momento de borrar porque son dos
 * preguntas distintas: la cuenta dice que es HOY y la VM dice de donde VIENE. Con
 * la marca, el panel puede mostrar el aviso desde el dia uno --"esta maquina se
 * borra si te quedas sin saldo"-- sin ir a buscar al dueño en cada listado.
 *
 * Pero una marca de procedencia que nadie apaga es una bomba de tiempo: un cliente
 * que pago hace seis meses y un dia se queda en cero perderia su VM porque nacio
 * durante la prueba. Por eso `salirDeTrial` limpia estas dos columnas en TODAS las
 * VMs del usuario, dentro de la misma transaccion del pago aprobado. La marca dice
 * "es una VM de prueba", no "alguna vez lo fue".
 *
 * El DEFAULT es `false` --el conservador: ninguna VM existente se vuelve borrable
 * por desplegar esto-- y el backfill marca las que hoy son de una cuenta trial. La
 * procedencia real hacia atras no se puede saber, pero esa es exactamente la
 * poblacion a la que la regla apunta, y estrenar la funcion con ese agujero
 * abierto seria dejar afuera justo a las VMs que motivaron todo esto.
 *
 * ------------------------------------------------------------------------
 * SE GUARDA LA FECHA, NO UN CONTADOR
 * ------------------------------------------------------------------------
 *
 * `trial_delete_after` es el instante en que la VM deja de estar protegida, escrito
 * al suspenderla. Guardar la fecha y no "cuantas horas le quedan" tiene dos
 * consecuencias que se quieren: el plazo queda CONGELADO al momento de la
 * suspension --bajar el ajuste de 24 a 8 no adelanta la ejecucion de alguien a
 * quien ya se le prometio un dia-- y el panel puede decir el dia y la hora en vez
 * de "en algun momento", que es la diferencia entre un aviso accionable y una
 * amenaza vaga.
 *
 * NULL significa "no tiene fecha", que es el estado de toda VM que no esta
 * suspendida por deuda. `liftSuspension` lo devuelve a NULL al reanimarla: sin
 * eso, una VM que volvio a andar porque el dueño recargo seguiria teniendo su
 * sentencia escrita y el barrido la borraria andando.
 *
 * El plazo vive en `app_settings` al lado de `trial_max_vms`, por los motivos ya
 * discutidos en `20260810000004`. `0` = no borrar nunca, la convencion del repo.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.boolean('created_by_trial').notNullable().defaultTo(false)
    t.datetime('trial_delete_after').nullable()
  })

  await knex.schema.alterTable('app_settings', (t) => {
    t.integer('trial_delete_after_hours').unsigned().notNullable().defaultTo(24)
  })

  // Las VMs que hoy son de una cuenta trial. Ver arriba: no es la procedencia
  // real, es la mejor aproximacion disponible y es la poblacion correcta.
  await knex('vms')
    .whereIn('owner_user_id', knex('users').select('id').where({ is_trial: true }))
    .update({ created_by_trial: true })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('created_by_trial')
    t.dropColumn('trial_delete_after')
  })

  await knex.schema.alterTable('app_settings', (t) => {
    t.dropColumn('trial_delete_after_hours')
  })
}
