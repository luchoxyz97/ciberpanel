'use strict'

/**
 * Entrar sin contraseña.
 *
 * ------------------------------------------------------------------------
 * POR QUE EL CIBER NO PUEDE PEDIR UNA CONTRASEÑA
 * ------------------------------------------------------------------------
 *
 * El cliente del ciber llega desde un telefono, muchas veces por primera vez y
 * casi siempre apurado --- tiene que hacer un tramite. Pedirle que invente una
 * contraseña, la escriba dos veces en un teclado en pantalla, espere un correo
 * de verificacion y recien ahi entre, es perder a la mayoria antes de que vean
 * el producto.
 *
 * Con enlace magico da su correo y entra. La cuenta existe --- que es lo que
 * hace falta para que pueda recuperar su saldo, discutir un pago y pedir soporte
 * --- pero no tiene que administrar ninguna credencial.
 *
 * Ademas resuelve la migracion: las 14 cuentas que vinieron del panel de hosting
 * llegaron con un hash imposible a proposito, asi que este es literalmente el
 * unico camino de entrada que tienen.
 *
 * ------------------------------------------------------------------------
 * SE GUARDA EL HASH DEL TOKEN, NO EL TOKEN
 * ------------------------------------------------------------------------
 *
 * Mismo criterio que `refresh_tokens`: quien lea esta tabla no tiene que poder
 * entrar como nadie. El token viaja en el correo y vive en la URL; lo que queda
 * en la base es su SHA-256, que sirve para verificar y no para suplantar.
 *
 * ------------------------------------------------------------------------
 * EN TABLA Y NO EN MEMORIA
 * ------------------------------------------------------------------------
 *
 * `consoleTickets` guarda sus tickets en memoria del proceso, y esta bien: viven
 * sesenta segundos y quien pierde uno pide otro apretando un boton. Un enlace
 * magico vive quince minutos, viaja por correo y es la UNICA forma de entrar: un
 * reinicio del backend --- un despliegue, un `systemctl restart` --- invalidaria
 * todos los enlaces en vuelo y la gente veria "este enlace no sirve" sin que
 * nada estuviera roto.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('enlaces_magicos', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
    // UNIQUE: dos enlaces distintos no pueden tener el mismo hash, y el indice
    // ademas hace barata la busqueda por token, que es la unica que se hace.
    t.string('token_hash', 64).notNullable().unique()
    t.timestamp('expira_at').notNullable()
    // `used_at` y no un booleano: sirve para investigar. "Se uso" no dice si fue
    // hace un minuto o hace tres dias, y en un reclamo de acceso eso importa.
    t.timestamp('used_at').nullable()
    // Desde donde se pidio. No identifica a nadie por si solo, pero es lo unico
    // que hay para mirar si alguien reporta enlaces que no pidio.
    t.string('ip_origen', 45).nullable()
    t.timestamps(true, true)
    t.index(['expira_at'], 'idx_enlaces_expira')
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('enlaces_magicos')
}
