'use strict'

/**
 * La sesion guarda CUAL imagen le toco.
 *
 * Antes guardaba solo la familia (`linux` / `windows`), que alcanzaba cuando el
 * sistema elegia la primera plantilla de esa familia. Desde que cada imagen dice
 * en que clase se ofrece, la eleccion es de una imagen CONCRETA --- puede haber
 * dos Linux distintos --- y hay que recordar cual, porque entre que se pide y se
 * entrega pasan minutos de cola y alguien pudo publicar otra.
 *
 * Sin FK a `os_templates`: la sesion tiene que sobrevivir a que se borre o se
 * republique la imagen. `familia` se conserva al lado por el mismo motivo por el
 * que se guarda `vm_nombre` --- en dos meses un id borrado no dice nada.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('sesiones', (t) => {
    t.integer('template_id').unsigned().nullable()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('sesiones', (t) => t.dropColumn('template_id'))
}
