'use strict'

/**
 * Lo que se detecta del sistema operativo, guardado en la VM.
 *
 * ------------------------------------------------------------------------
 * POR QUE ACA Y NO EN UNA TABLA DE CATALOGO
 * ------------------------------------------------------------------------
 *
 * La tentacion es una tabla de sistemas operativos con sus capacidades. No se
 * hizo, por tres motivos:
 *
 *  1. La rama de Windows la reporta `virt-inspector` sola (`product_variant`),
 *     asi que un catalogo a mano seria una segunda fuente de verdad que se
 *     desincroniza del disco real el dia que alguien instala algo que no esta
 *     en la lista.
 *  2. Ya existe `os_templates.windows_branch` con ese mismo enum, y es dato
 *     muerto: lo valida la API y lo muestra el admin, pero ningun archivo de
 *     runtime lo consulta. Otra tabla repetiria el patron.
 *  3. Los ~40 puntos del panel que se comportan distinto segun el SO parten
 *     todos en `linux` vs `windows`. Un catalogo de capacidades tendria dos
 *     filas utiles.
 *
 * Esto describe A ESTA MAQUINA, no a una categoria, asi que vive en su fila.
 *
 * ------------------------------------------------------------------------
 * os_detected_source
 * ------------------------------------------------------------------------
 *
 * No es adorno: los tres canales no valen lo mismo.
 *
 *   guest-agent  lo dijo el sistema que esta CORRIENDO. Es la verdad.
 *   disk         se leyo el disco con la VM apagada (o encendida, y ahi puede
 *                haber quedado a medio escribir). Es lo que hay INSTALADO, que
 *                no siempre es lo que corre -- un disco puede tener dos.
 *   template     se dedujo de la plantilla de origen. No se miro la maquina.
 *
 * Guardarlo permite que la pantalla diga "esto lo lei del disco" en vez de
 * afirmar de mas, y es lo que hace honesto ofrecer un boton de redeteccion.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    // Mismo vocabulario que `os_templates.os_variant`: `ubuntu`, `debian`,
    // `redhat-based`, `windows`...
    t.string('os_variant', 64).nullable()
    // Mismo enum que `os_templates.windows_branch`. NULL en Linux.
    t.enu('windows_branch', ['client', 'server'], { useNative: false }).nullable()
    t.enu('os_detected_source', ['guest-agent', 'disk', 'template'], { useNative: false }).nullable()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('os_detected_source')
    t.dropColumn('windows_branch')
    t.dropColumn('os_variant')
  })
}
