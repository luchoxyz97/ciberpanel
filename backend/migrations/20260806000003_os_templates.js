'use strict'

/**
 * Catalogo de plantillas .qcow2 (ABM de la seccion 3.1 de cibercp.md).
 * En esta fase la tabla arranca vacia: /var/lib/libvirt/templates existe pero
 * todavia no se descargo ninguna imagen base.
 *
 * `provisioner` distingue como se inyecta la configuracion inicial:
 *   cloud-init      -> imagenes cloud de Linux
 *   cloudbase-init  -> Windows (cloud-init no corre en Windows)
 *   none            -> plantilla sin automatizacion, se configura a mano
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('os_templates', (t) => {
    t.increments('id').primary()
    t.string('name', 128).notNullable().unique()
    t.enu('os_family', ['linux', 'windows'], { useNative: false }).notNullable()
    t.string('os_variant', 64).nullable()
    t.string('logo_url', 255).nullable()
    t.string('image_path', 512).notNullable()
    t.integer('min_disk_gb').unsigned().notNullable().defaultTo(10)
    t.integer('min_memory_mb').unsigned().notNullable().defaultTo(1024)
    t.string('default_user', 64).nullable()
    t.enu('provisioner', ['cloud-init', 'cloudbase-init', 'none'], { useNative: false })
      .notNullable().defaultTo('cloud-init')
    t.boolean('enabled').notNullable().defaultTo(true)
    t.timestamps(true, true)
    t.index('enabled')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('os_templates')
}
