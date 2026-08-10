'use strict'

/**
 * Que planes puede elegir una cuenta de prueba.
 *
 * El tope de VMs por trial acota la CANTIDAD; esto acota el TAMAÑO, que es la otra
 * mitad de lo mismo. Un trial con una sola VM de "Alto rendimiento" se lleva 8 de
 * los 48 vCPU del host: con seis cuentas de prueba el servidor esta lleno sin que
 * nadie haya pagado un peso. Con el catalogo acotado a los planes chicos, la misma
 * cuenta ocupa 1 vCPU y hacen falta cuarenta y ocho para llegar al mismo lugar.
 *
 * ------------------------------------------------------------------------
 * SE GRISA, NO SE OCULTA
 * ------------------------------------------------------------------------
 *
 * `enabled` --el flag que ya existia-- hace que el plan desaparezca del catalogo
 * para quien no lo administra, porque un plan dado de baja no le interesa a nadie.
 * Este es al reves a proposito: el plan que un trial NO puede elegir es
 * justamente el que queremos que vea. Deshabilitado y con el motivo al lado es un
 * argumento de venta; escondido es una funcion que nadie sabe que existe.
 *
 * Por eso `GET /plans` no filtra por esta columna, y por eso el asistente lo pinta
 * con el mismo tratamiento que ya les da a los planes que no entran en el host o
 * que no llegan al minimo de la plantilla: opaco, no clickeable y con la razon
 * escrita debajo.
 *
 * ------------------------------------------------------------------------
 * DEFAULT `true`, Y SIN BACKFILL
 * ------------------------------------------------------------------------
 *
 * Que un plan este disponible para todos es lo que pasa hoy, asi que ese es el
 * unico default que cumple la promesa de siempre: desplegar esto no cambia el
 * significado de nada de lo que ya existe.
 *
 * El default contrario seria ademas el error caro. Con `false`, la migracion
 * dejaria a TODAS las cuentas de prueba sin un solo plan que elegir --el panel
 * sigue funcionando pero el alta se vuelve imposible-- hasta que alguien entre a
 * la pantalla de planes y lo arregle. Y el sintoma seria un asistente con todo
 * grisado, que se lee como una falla y no como una configuracion.
 *
 * Se apagan a mano los que convenga, que es una decision de negocio y se toma de a
 * un plan por vez.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('plans', (t) => {
    t.boolean('trial_allowed').notNullable().defaultTo(true)
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('plans', (t) => {
    t.dropColumn('trial_allowed')
  })
}
