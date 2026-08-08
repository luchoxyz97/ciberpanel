'use strict'

/**
 * Ajustes de presentacion del panel, en una fila unica (id = 1).
 *
 * El nombre vive en la BASE y no en una variable de entorno a proposito: el
 * frontend es un build estatico de Vite, asi que un `PANEL_NAME` compilado
 * obligaria a **recompilar y volver a publicar** para cambiar un texto. Desde la
 * base lo cambia el superadmin y se ve en el proximo refresco.
 *
 * `PANEL_NAME` igual sirve, pero solo como valor INICIAL: lo lee el seed en una
 * instalacion nueva. Una vez que la fila existe, manda la base -- si no, cada
 * despliegue pisaria lo que alguien configuro desde el panel.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('app_settings', (t) => {
    t.increments('id').primary()
    t.string('panel_name', 64).notNullable().defaultTo('VPS Control Panel')
    t.timestamps(true, true)
  })

  await knex('app_settings').insert({
    id: 1,
    panel_name: process.env.PANEL_NAME || 'VPS Control Panel'
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('app_settings')
}
