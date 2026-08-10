'use strict'

/**
 * El isotipo del panel: la imagen que va al lado del nombre en la barra.
 *
 * Vive en `app_settings` y no en el `.env` por el mismo motivo que `panel_name` y
 * que `support_email` -- el frontend es un build estatico de Vite, asi que un
 * valor compilado obligaria a recompilar y volver a publicar para cambiar una
 * imagen. Desde la base lo cambia el superadmin y se ve en el proximo refresco.
 *
 * 512 y no 190 como `support_email`: una direccion de correo tiene un largo
 * acotado por el propio estandar, una URL de CDN con firma no. Esta columna no
 * se indexa ni se busca, asi que el ancho no cuesta nada.
 *
 * NULLABLE, y el vacio es un estado LEGITIMO: significa "sin icono", y la barra
 * queda mostrando solo el nombre. Por eso no lleva `notNullable()`: una columna
 * con `DEFAULT ''` no sabria distinguir "lo borraron a proposito" de "nunca se
 * configuro", y la pantalla de ajustes necesita poder sacarlo.
 *
 * El valor sembrado apunta al archivo que viaja en el build (`frontend/public/`,
 * que Vite copia tal cual a la raiz del sitio). Se siembra en vez de dejarlo en
 * NULL para que una instalacion nueva tenga marca sin que nadie configure nada;
 * quien no lo quiera, vacia el campo.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.string('logo_url', 512).nullable()
  })

  await knex('app_settings').where({ id: 1 }).update({
    logo_url: '/isotipo.png',
    updated_at: knex.fn.now()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.dropColumn('logo_url')
  })
}
