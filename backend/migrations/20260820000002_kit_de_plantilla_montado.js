'use strict'

/**
 * El kit de aprovisionamiento montado en una VM que se esta armando.
 *
 * Es el mismo papel que cumple `vms.mounted_iso` para el instalador: el dominio
 * se REDEFINE cada vez que se monta o expulsa un medio (`redefinirConIso`), y
 * lo que no este guardado en la fila desaparece del XML en la siguiente
 * redefinicion. Sin esta columna, montar el kit y despues tocar el ISO de
 * instalacion le sacaria el kit a la VM sin que nadie lo pidiera -- y el sintoma
 * seria que el comando que el panel dice que hay que correr apunta a un CD que
 * ya no esta.
 *
 * Guarda la RUTA y no el nombre, a diferencia de `mounted_iso`: el kit no vive
 * en la biblioteca de ISOs del host (que es de solo lectura y se llena por scp)
 * sino que lo genera el panel por cada VM.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.string('kit_iso_path', 512).nullable().after('mounted_iso')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('kit_iso_path')
  })
}
