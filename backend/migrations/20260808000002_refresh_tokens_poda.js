'use strict'

/**
 * Indices para poder podar `refresh_tokens`.
 *
 * La tabla solo crecia: se inserta una fila por emision, la rotacion emite una
 * nueva en cada renovacion (cada 15 minutos por pestana abierta) y revocar solo
 * marca `revoked_at` -- nunca borra. Con veinte pestanas eso son ~1.900 filas
 * por dia que ya no sirven para nada.
 *
 * El indice `(user_id, expires_at)` que ya existia no ayuda a la poda: `user_id`
 * es la columna lider, y la poda no filtra por usuario. Hacen falta estos dos.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('refresh_tokens', (t) => {
    t.index('expires_at', 'idx_refresh_tokens_expires_at')
    t.index('revoked_at', 'idx_refresh_tokens_revoked_at')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('refresh_tokens', (t) => {
    t.dropIndex('expires_at', 'idx_refresh_tokens_expires_at')
    t.dropIndex('revoked_at', 'idx_refresh_tokens_revoked_at')
  })
}
