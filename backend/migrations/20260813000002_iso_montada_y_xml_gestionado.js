'use strict'

/**
 * ISO de arranque montada, y quien manda sobre el XML de cada dominio.
 *
 * ------------------------------------------------------------------------
 * mounted_iso
 * ------------------------------------------------------------------------
 *
 * Guarda el NOMBRE DE ARCHIVO (basename), no la ruta absoluta. La ruta se
 * revalida contra el listado real del directorio en cada operacion, asi un ISO
 * borrado del host por fuera del panel no deja atras un path fantasma que se
 * pueda reusar. `NULL` = bandeja vacia.
 *
 * Es la UNICA fuente de verdad del estado del CD: de ella se deriva tanto que
 * dice el boton (Montar / Expulsar) como que orden de arranque corresponde
 * reconstruir. No se guarda el boot order aparte porque serian dos columnas que
 * pueden contradecirse, y la contradiccion no tendria arbitro.
 *
 * ------------------------------------------------------------------------
 * xml_gestionado_por_panel, y por que no alcanzaba `managed`
 * ------------------------------------------------------------------------
 *
 * Cambiar de que arranca una VM exige regenerar su XML de libvirt entero (el
 * panel no tiene parser de XML, y parchear el `dumpxml` con reemplazo de texto
 * es peor). Eso es seguro SOLO para los dominios que definio el panel: para uno
 * hecho a mano, regenerarlo le borra todo lo que el generador no conoce.
 *
 * La marca natural parecia `vms.managed`, pero NO sirve: las VMs adoptadas del
 * host se marcan `managed = 1` cuando el panel pasa a administrarlas (lo hace el
 * seed `06_migrate_managed`), y siguen teniendo un XML que el panel nunca
 * escribio. Usar `managed` como guarda dejaria pasar justo el caso que hay que
 * proteger.
 *
 * `template_id IS NULL` tampoco sirve como discriminador: las VMs vacias -- que
 * son nuevas, generadas por el panel y las que MAS necesitan montar ISOs-- no
 * tienen plantilla tampoco.
 *
 * Por eso una columna propia, que dice una sola cosa y no se deduce de ninguna
 * otra: "este XML lo escribi yo". Backfill en `false` para todo lo que ya
 * existe, que por definicion se definio antes de que esta marca existiera.
 * `createVm` la inserta en `true` de ahora en mas.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.string('mounted_iso', 255).nullable()
    t.boolean('xml_gestionado_por_panel').notNullable().defaultTo(false)
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('xml_gestionado_por_panel')
    t.dropColumn('mounted_iso')
  })
}
