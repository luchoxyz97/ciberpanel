'use strict'

/**
 * Rama de Windows de cada plantilla: CLIENTE o SERVIDOR.
 *
 * No es una etiqueta decorativa. Las dos ramas se comportan distinto en tres
 * cosas que ya costaron caro, y hasta ahora ese conocimiento vivia repartido en
 * comentarios en prosa (`templates/make-unattend.sh`) en vez de ser un dato que
 * el panel pueda consultar:
 *
 *   1. La cuenta `Administrator` integrada. En la rama CLIENTE la deshabilita
 *      `capisp.dll::DisableAdministratorIfApplicable`, tanto en el
 *      `sysprep /generalize` de la plantilla como en el pase `specialize` del
 *      primer arranque de CADA clon. En la rama servidor no. Ese fue el bug de
 *      Windows 10 LTSC: contrasena correcta, cuenta apagada, login imposible.
 *   2. `SkipMachineOOBE`/`SkipUserOOBE` estan deprecados y en la rama cliente
 *      hacen que OOBE termine sin procesar `<FirstLogonCommands>`.
 *   3. La carpeta de drivers virtio: `2k19`/`2k22`/`2k25` contra `w10`/`w11`.
 *
 * Se podria derivar de `os_variant`, pero eso es una etiqueta de texto libre
 * (`z.string().max(64)` en routes/templates.js) y esto es una decision de
 * comportamiento que el codigo consulta. Un dato que se infiere de una cadena
 * libre se rompe el dia que alguien escribe "win11" en vez de "windows-11".
 *
 * NULL en las plantillas Linux, donde la pregunta no significa nada.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('os_templates', (t) => {
    t.enu('windows_branch', ['client', 'server'], { useNative: false })
      .nullable().after('os_variant')
  })

  // Las dos que ya existen. Se hace por `os_variant` y no por nombre porque el
  // nombre es editable desde el panel.
  await knex('os_templates').where({ os_family: 'windows', os_variant: 'win10' }).update({ windows_branch: 'client' })
  await knex('os_templates').where({ os_family: 'windows', os_variant: 'win2k22' }).update({ windows_branch: 'server' })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('os_templates', (t) => {
    t.dropColumn('windows_branch')
  })
}
