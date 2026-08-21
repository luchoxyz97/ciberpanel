'use strict'

/**
 * Si el CD de complementos (virtio-win) esta montado.
 *
 * Va en su propia columna y no se deduce del XML: el panel tiene que poder
 * dibujar el interruptor sin salir a leer el dominio con `virsh dumpxml` en cada
 * carga del listado. Es el mismo criterio que `mounted_iso`, que ya vivia aca
 * por la misma razon.
 *
 * Se llama `additions_montadas` --- «guest additions» --- porque es el nombre que
 * la gente busca. En KVM el paquete equivalente es el ISO virtio-win: drivers de
 * disco y red, `qemu-guest-agent` y `spice-vdagent`.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.boolean('additions_montadas').notNullable().defaultTo(false)
      .comment('El CD virtio-win esta en el XML del dominio')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => t.dropColumn('additions_montadas'))
}
