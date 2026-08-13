'use strict'

/**
 * Interruptor para dejar de ofrecer IPs publicas dedicadas.
 *
 * Las direcciones del pool llegan por el tunel WireGuard. El dia que ese rango
 * se pierda -- se cae el proveedor, se vence el alquiler, queda solo el internet
 * residencial del operador-- el panel tiene que poder dejar de entregarlas. Hoy
 * los unicos frenos son que el pool se quede sin filas `free` y que la cuenta
 * sea trial, y ninguno de los dos es una decision: son accidentes.
 *
 * ------------------------------------------------------------------------
 * POR QUE EN network_settings Y NO EN billing_settings
 * ------------------------------------------------------------------------
 *
 * Tienta ponerlo al lado de `price_per_public_ip_hour`, que es lo unico que hoy
 * habla de la IP publica en una tabla de ajustes. Pero ese campo gobierna CUANTO
 * SALE, y este gobierna SI EXISTE, que no es lo mismo ni se administra en la
 * misma pantalla ni con el mismo permiso. `network_settings` ya es la fila unica
 * de configuracion global de red, y este flag es exactamente del mismo tipo que
 * `cutover_active`: un booleano operativo de superadmin, con su timestamp al
 * lado para poder decir DESDE CUANDO en la pantalla.
 *
 * ------------------------------------------------------------------------
 * POR QUE ARRANCA EN true
 * ------------------------------------------------------------------------
 *
 * Al reves que `registration_enabled` (que nace apagado porque nadie pidio abrir
 * el registro), este nace encendido: la instalacion que corre esta migracion YA
 * viene ofreciendo IPs publicas, y desplegar no puede cambiarle el
 * comportamiento a nadie. Apagarlo es siempre una decision explicita.
 *
 * Apagarlo NO le saca la IP a nadie: solo corta la entrega de direcciones
 * nuevas. Mover las VMs que ya la tienen es una operacion aparte y con
 * previsualizacion, porque le cambia la IP a clientes reales.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('network_settings', (t) => {
    t.boolean('dedicated_ip_enabled').notNullable().defaultTo(true)
    // Cuando se apago. Se muestra en la pantalla ("Apagado desde el ..."), asi
    // el operador que vuelve despues de un mes sabe si el corte fue de ayer o
    // viene de antes. Vuelve a NULL al reencender, igual que `cutover_at`.
    t.timestamp('dedicated_ip_disabled_at').nullable()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('network_settings', (t) => {
    t.dropColumn('dedicated_ip_disabled_at')
    t.dropColumn('dedicated_ip_enabled')
  })
}
