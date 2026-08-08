'use strict'

/**
 * La NAT compartida pasa a ser el modo por defecto de una VM nueva.
 *
 * Hasta ahora toda VM nacia con una IPv4 publica del pool, y el usuario no se
 * enteraba: el asistente le pedia elegir un bridge, pero la lista se alimentaba
 * de `GET /network/bridges` -que exige `network.bridges.read`, un permiso que el
 * rol Usuario no tiene-, asi que el selector le llegaba vacio y el backend caia
 * en el `is_default`. 17 direcciones para un panel que aspira a mas de 17 VMs es
 * una cuenta que no cierra, y la mayoria de las VMs no necesita ser alcanzable
 * desde internet: entran por la consola del panel. La IP publica pasa a ser algo
 * que se PIDE y se paga aparte.
 *
 * `is_default` deja de ser el mecanismo principal de eleccion: el alta ahora
 * decide por MODO (`public_ip` en el body, ver routes/vms.js) y solo cae en el
 * default cuando el pedido no dice nada. Se lo mueve igual para que la etiqueta
 * "por defecto" que muestra el panel no diga lo contrario que el codigo.
 *
 * NO toca ninguna VM existente: `vms.network_bridge_id` ya esta escrito en cada
 * fila y el bridge de una VM no se recalcula nunca.
 */

exports.up = async function up (knex) {
  // Se apagan todos primero: `is_default` no tiene un UNIQUE que lo garantice y
  // dos filas en true dejarian el desempate librado al orden del SELECT.
  await knex('network_bridges').update({ is_default: false, updated_at: knex.fn.now() })

  await knex('network_bridges').where({ name: 'vmlan' }).update({
    is_default: true,
    notes: 'NAT compartida por VPN. Bridge por defecto: IP privada + salida SNAT, sin exposicion a internet.',
    updated_at: knex.fn.now()
  })

  await knex('network_bridges').where({ name: 'wanip' }).update({
    notes: 'IP publica dedicada por VM. Se pide explicitamente al crear la VM y se cobra aparte.',
    updated_at: knex.fn.now()
  })
}

exports.down = async function down (knex) {
  await knex('network_bridges').update({ is_default: false, updated_at: knex.fn.now() })
  await knex('network_bridges').where({ name: 'wanip' }).update({
    is_default: true,
    notes: 'IP publica dedicada por VM. Bridge por defecto.',
    updated_at: knex.fn.now()
  })
}
