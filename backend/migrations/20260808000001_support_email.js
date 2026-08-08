'use strict'

/**
 * Correo de contacto del panel.
 *
 * Nace para la pantalla de cuenta suspendida: decirle a alguien que su cuenta
 * fue suspendida sin decirle a quien reclamar es dejarlo sin salida. Va en
 * `app_settings` y no en el `.env` por el mismo motivo que `panel_name` -- el
 * frontend es un build estatico, y un valor compilado obligaria a recompilar y
 * publicar de nuevo para cambiar una direccion de correo.
 *
 * Nullable a proposito: si no hay direccion cargada, la pantalla dice "contacta
 * a un administrador" y no muestra un enlace roto.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.string('support_email', 190).nullable()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.dropColumn('support_email')
  })
}
