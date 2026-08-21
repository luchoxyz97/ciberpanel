'use strict'

/**
 * El barrido final de lo que quedaba del panel de hosting.
 *
 * ------------------------------------------------------------------------
 * LAS CUENTAS DE PRUEBA
 * ------------------------------------------------------------------------
 *
 * `is_trial` existia para una pregunta que el ciber contesta de otra forma: "a
 * esta persona, ¿cuanto le doy antes de que pague?". En el panel eso era un
 * estado de la CUENTA con sus topes, su vencimiento y su barrido de borrado; en
 * el ciber es simplemente la clase gratis --- quince minutos, cola larga, sin
 * extension --- y la clase se decide en cada sesion, no una vez al registrarse.
 *
 * Tener las dos es tener dos respuestas para lo mismo, y ademas una que ya no se
 * actualizaba: nada ponia `is_trial` en falso desde que se fueron los creditos.
 *
 * ------------------------------------------------------------------------
 * LO DEMAS
 * ------------------------------------------------------------------------
 *
 *  - `vms.internet_egress`: el interruptor de cortarle internet a una VM se fue
 *    con la poda de red. La columna quedo mintiendo: decia `true` sin que nada
 *    la mirara.
 *  - `vms.remote_port`: el puerto de administracion adentro del huesped. Tenia
 *    sentido cuando el panel publicaba SSH y RDP; el ciber no publica ninguno.
 *  - Los topes de trial en `app_settings`.
 */

exports.up = async function up (knex) {
  for (const [tabla, columnas] of [
    ['users', ['is_trial']],
    ['vms', ['created_by_trial', 'trial_delete_after', 'internet_egress', 'remote_port']],
    ['app_settings', ['trial_max_vms', 'trial_delete_after_hours']]
  ]) {
    for (const col of columnas) {
      if (await knex.schema.hasColumn(tabla, col)) {
        await knex.schema.alterTable(tabla, (t) => t.dropColumn(col))
      }
    }
  }
}

exports.down = async function down () {
  throw new Error('Irreversible: se borraron columnas con sus datos.')
}
