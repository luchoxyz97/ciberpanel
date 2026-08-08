'use strict'

/**
 * Deteccion del sistema operativo huesped y del puerto de acceso remoto.
 *
 * Hasta ahora el SO solo se conocia indirectamente, via `os_templates.os_family`
 * de la plantilla con la que se creo la VM. Eso deja afuera a las VMs adoptadas
 * (`template_id IS NULL`), que son justamente las que provocaban el bug de
 * ofrecer RDP contra un huesped Linux -> "error de autenticacion".
 *
 * Con estas columnas el panel decide que via de acceso mostrar (SSH o RDP)
 * a partir de lo que hay CORRIENDO en la VM, no de lo que dice el catalogo.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    // 'unknown' hasta la primera deteccion exitosa: la UI muestra las dos vias
    // de acceso en vez de adivinar mal.
    t.enu('os_family', ['linux', 'windows', 'unknown'], { useNative: false })
      .notNullable().defaultTo('unknown').after('template_id')
    // Texto legible reportado por el guest agent, ej. "Ubuntu 26.04 LTS".
    t.string('os_name', 128).nullable().after('os_family')
    // Puerto de administracion DENTRO de la VM (22 o 3389). El puerto publico
    // es el ofuscado de `vm_port_forwards`, que es otra cosa.
    t.integer('remote_port').unsigned().nullable().after('os_name')
    t.timestamp('os_detected_at').nullable().after('remote_port')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('os_family')
    t.dropColumn('os_name')
    t.dropColumn('remote_port')
    t.dropColumn('os_detected_at')
  })
}
