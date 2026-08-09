'use strict'

/**
 * Preferencias visuales por usuario: tema y foto de perfil.
 *
 * (`locale` ya lo agrego la migracion del registro publico, porque el motor de
 * correo lo necesita para elegir en que idioma escribirle a cada uno.)
 *
 * ------------------------------------------------------------------------
 * POR QUE EL BLOB VA EN OTRA TABLA Y LA CLAVE NO
 * ------------------------------------------------------------------------
 *
 * Varios lugares del codigo hacen `db('users').where(...).first()` **sin
 * `select`** -- `routes/users.js` lo hace al crear y al editar, entre otros. Con
 * una columna MEDIUMBLOB en `users`, cada una de esas consultas empezaria a
 * arrastrar decenas de KB por fila sin que nadie lo note y sin que ninguna
 * pantalla lo muestre: el tipo de costo que aparece meses despues como "el panel
 * esta lento" y no se le puede atribuir a nada.
 *
 * La CLAVE si va en `users`, y es al reves por el mismo razonamiento:
 * `authenticate` relee al usuario en CADA request (`userContext`), asi que meter
 * un `leftJoin` en ese camino caliente para traer un varchar de 32 seria pagar
 * un join por request para ahorrar 32 bytes por fila.
 *
 * ------------------------------------------------------------------------
 * `t.specificType('data', 'MEDIUMBLOB')` Y NO `t.binary()`
 * ------------------------------------------------------------------------
 *
 * `t.binary()` de knex compila a `BLOB` en MySQL/MariaDB, que son **64 KB**. Un
 * avatar de 256x256 en WebP pesa 15-25 KB, asi que ENTRA -- y por eso el error no
 * aparece en ninguna prueba. Salta en produccion, con la primera imagen que un
 * navegador viejo mande como JPEG grande, y el sintoma es un `ER_DATA_TOO_LONG`
 * sobre una columna que "andaba bien".
 *
 * ------------------------------------------------------------------------
 * `theme` es varchar y no enum
 * ------------------------------------------------------------------------
 *
 * Agregar el octavo tema con un enum seria otra migracion con lock sobre
 * `users`. La validacion vive en zod y el frontend cae al tema por defecto ante
 * un id que no conoce: una preferencia cosmetica no es un limite de seguridad, y
 * un valor invalido acá no puede hacer mas daño que pintar el panel del color
 * equivocado.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.alterTable('users', (t) => {
    t.string('theme', 32).notNullable().defaultTo('gcp-light')
    // UNIQUE porque es la URL publica de la foto: dos usuarios con la misma
    // clave se verian la foto del otro. Nullable porque la mayoria no sube
    // ninguna, y ahi el panel dibuja las iniciales.
    t.string('avatar_key', 32).nullable().unique()
  })

  await knex.schema.createTable('user_avatars', (t) => {
    // PK = user_id: una foto por usuario, garantizado por la tabla y no por un
    // `delete` previo que alguien pueda olvidarse.
    t.integer('user_id').unsigned().primary()
      .references('id').inTable('users').onDelete('CASCADE')
    t.string('mime_type', 32).notNullable()
    t.integer('byte_size').unsigned().notNullable()
    t.specificType('data', 'MEDIUMBLOB').notNullable()
    t.timestamps(true, true)
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('user_avatars')
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('avatar_key')
    t.dropColumn('theme')
  })
}
