'use strict'

/**
 * Baja el esquema de todo lo que el ciber no tiene, y agrega lo unico que si
 * necesita.
 *
 * ------------------------------------------------------------------------
 * POR QUE UNA MIGRACION NUEVA Y NO BORRAR LAS VIEJAS
 * ------------------------------------------------------------------------
 *
 * Las migraciones que crearon estas tablas se quedan donde estan. Borrar un
 * archivo de migracion YA APLICADO deja el directorio corrupto para knex --
 * `migrate:latest` falla con "the migration directory is corrupt" y no corre
 * ninguna otra--, asi que el camino correcto es una migracion nueva que baje lo
 * que sobra. El historial dice lo que paso; el esquema dice lo que hay.
 *
 * ------------------------------------------------------------------------
 * EL ORDEN NO ES ALFABETICO
 * ------------------------------------------------------------------------
 *
 * `vms.ip_pool_id` tiene una clave foranea contra `ip_pool`: hay que soltar la
 * columna ANTES de bajar la tabla, o el DROP falla. Lo mismo con las tablas de
 * union, que se bajan antes que las que referencian.
 *
 * ------------------------------------------------------------------------
 * `uses_mark_routing`
 * ------------------------------------------------------------------------
 *
 * Es lo unico que queda del viejo `operation_mode`, y no es un residuo: dice si
 * la salida a internet del host es la ruta por defecto o hay que marcar el
 * trafico para que tome otra tabla. En este host la salida va por un tunel al
 * que se llega con `fwmark 1 -> tabla 100`, asi que sin la marca las VMs tienen
 * NAT y no tienen internet. Arranca en `true` porque ese es el host de hoy: un
 * default que deja las sesiones sin internet es un default que nadie descubre
 * hasta que alguien se queja.
 */

const TABLAS = [
  // Presupuestos: las de union primero.
  'quote_item_links',
  'quote_items',
  'quotes',
  // VPN de clientes.
  'vpn_peers',
  'vpn_network_vms',
  'vpn_networks',
  // Redes internas.
  'vpc_network_vms',
  'vpc_networks',
  // Publicacion de puertos.
  'vm_port_forwards',
  // Pool de IPs publicas.
  'ip_pool'
]

const COLUMNAS_DE_RED = [
  'cutover_active', 'cutover_at',
  'dedicated_ip_enabled', 'dedicated_ip_disabled_at',
  'operation_mode', 'operation_mode_changed_at',
  'uplink_interface', 'publish_address', 'public_hostname',
  'trusted_cidrs', 'public_port_max', 'reserved_host_ports',
  'vpn_endpoint_host', 'vpn_mtu'
]

exports.up = async function up (knex) {
  const tieneIpPool = await knex.schema.hasColumn('vms', 'ip_pool_id')
  if (tieneIpPool) {
    await knex.schema.alterTable('vms', (t) => {
      t.dropForeign(['ip_pool_id'])
      t.dropColumn('ip_pool_id')
    })
  }

  for (const tabla of TABLAS) {
    if (await knex.schema.hasTable(tabla)) await knex.schema.dropTable(tabla)
  }

  await knex.schema.alterTable('network_settings', (t) => {
    t.boolean('uses_mark_routing').notNullable().defaultTo(true)
      .comment('Si la salida a internet exige marcar el trafico para tomar otra tabla de ruteo')
  })

  for (const col of COLUMNAS_DE_RED) {
    if (await knex.schema.hasColumn('network_settings', col)) {
      await knex.schema.alterTable('network_settings', (t) => t.dropColumn(col))
    }
  }

  // Tarifas de recursos que ya no existen.
  for (const [tabla, col] of [['billing_settings', 'price_per_public_ip_hour'],
    ['billing_settings', 'price_per_vpn_network_hour'],
    ['plans', 'price_per_public_ip_hour']]) {
    if (await knex.schema.hasColumn(tabla, col)) {
      await knex.schema.alterTable(tabla, (t) => t.dropColumn(col))
    }
  }
}

/**
 * No hay vuelta atras, y decirlo es mas honesto que fingirla.
 *
 * Un `down` que recree las tablas vacias no restaura nada: los datos se fueron
 * con el DROP. Escribirlo daria la impresion de que revertir es seguro, que es
 * justo lo contrario de lo que pasa. Para volver a este punto se restaura un
 * respaldo de la base.
 */
exports.down = async function down () {
  throw new Error('Irreversible: esta migracion borra tablas y sus datos. Para volver atras, restaurar un respaldo.')
}
