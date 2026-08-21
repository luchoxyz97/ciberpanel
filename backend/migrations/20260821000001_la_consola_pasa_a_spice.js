'use strict'

/**
 * La consola grafica deja de ser VNC.
 *
 * ---------------------------------------------------------------------------
 * QUE CAMBIA Y POR QUE
 * ---------------------------------------------------------------------------
 *
 * RFB -- el protocolo de VNC -- no lleva audio, no tiene ningun canal por donde
 * pedirle al huesped que cambie de resolucion, y comprime peor sobre un enlace
 * con latencia. Este host sale por un tunel WireGuard con MTU 1400 y ~30 ms.
 *
 * SPICE resuelve las tres: audio en Opus (~64 kbit/s contra los ~1,4 Mbit/s que
 * costaria mandarlo en crudo), redimensionado del huesped por el canal del
 * agente, y compresion por region.
 *
 * ---------------------------------------------------------------------------
 * ESTA COLUMNA CASI NO SE USA, Y SE RENOMBRA IGUAL
 * ---------------------------------------------------------------------------
 *
 * Nadie lee `vnc_port` para conectarse: el proxy pregunta el puerto en vivo con
 * `hostInventory.describeDomain`, porque libvirt lo reasigna con `autoport` en
 * cada arranque, y la fila puede estar vieja. La columna es informativa.
 *
 * Se renombra igual porque una columna llamada `vnc_port` en un panel que no
 * habla VNC es una mentira que el proximo que lea el esquema va a creer. Y
 * porque el pedido era que no quedara nada de VNC.
 *
 * Los valores viejos se descartan (`NULL`): son puertos de VNC de dominios que
 * ya no existen, y dejarlos ahi con el nombre nuevo seria peor que no tener el
 * dato.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.renameColumn('vnc_port', 'spice_port')
  })
  await knex('vms').update({ spice_port: null })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.renameColumn('spice_port', 'vnc_port')
  })
}
