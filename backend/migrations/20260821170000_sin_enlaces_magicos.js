'use strict'

/**
 * Se saca la tabla de enlaces magicos.
 *
 * La entrada del ciber vuelve a ser registro con contraseña y verificacion por
 * correo: nadie entra sin cuenta, que es lo que ya estaba decidido, y el enlace
 * magico era una forma distinta de llegar al mismo lugar. Una sola puerta es
 * una puerta que no se puede contradecir.
 *
 * La migracion que la creo se queda donde esta --- borrar una ya aplicada deja
 * el directorio corrupto para knex --- y esta la baja. Es el mismo criterio que
 * la limpieza de red.
 */

exports.up = async function up (knex) {
  await knex.schema.dropTableIfExists('enlaces_magicos')
  // La plantilla de correo tambien: un catalogo que describe un correo que ya no
  // se manda es el mismo problema que un manual desactualizado.
  await knex('email_templates').where('template_key', 'auth.magicLink').del()
}

exports.down = async function down (knex) {
  await knex.schema.createTable('enlaces_magicos', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable().references('id').inTable('users').onDelete('CASCADE')
    t.string('token_hash', 64).notNullable().unique()
    t.timestamp('expira_at').notNullable()
    t.timestamp('used_at').nullable()
    t.string('ip_origen', 45).nullable()
    t.timestamps(true, true)
  })
}
