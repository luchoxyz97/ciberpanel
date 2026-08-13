'use strict'

const db = require('../db/knex')

/**
 * Quien comparte red interna con quien, para el firewall.
 *
 * ---------------------------------------------------------------------------
 * POR QUE ESTO VIVE EN SU PROPIO ARCHIVO
 * ---------------------------------------------------------------------------
 *
 * Lo natural habria sido dejarlo dentro de `networkEngine.loadState()`, que es
 * donde vive la consulta gemela de `vpn_network_vms`. No se puede: el servicio
 * `vpcNetworks` requiere `networkEngine` (para reconciliar el firewall al borrar
 * una red), asi que si `networkEngine` requiriera `vpcNetworks` habria un ciclo.
 * Node no explota con eso -- devuelve un `exports` a medio poblar-- y el sintoma
 * aparece lejos del error, en la primera funcion que resulte estar todavia en
 * `undefined`. Ya paso una vez en este proyecto y por eso existe
 * `test/modules.test.js`.
 *
 * Este archivo no requiere a ninguno de los dos, asi que los dos lo pueden usar.
 */

/**
 * Las cuatro condiciones son las que sostienen el aislamiento. Las tres
 * primeras son las mismas que las de `vpn_network_vms` en `loadState`, por los
 * mismos motivos:
 *
 *   - `enabled`: apagar una red la tiene que dejar sin efecto en el proximo
 *     sync, sin borrarla.
 *   - `users.status = 'active'`: suspender una cuenta le cierra el acceso entre
 *     sus maquinas en el proximo sync, sin depender de que la ruta de suspension
 *     haya llegado a correr entera.
 *   - **El owner match no es redundante** con la validacion de la ruta: es la
 *     red de contencion. Si una VM cambiara de dueno y quedara una membresia
 *     vieja sin limpiar, esta condicion la ignora igual y el acceso se corta en
 *     el proximo sync, en vez de sobrevivir a la transferencia. (La limpieza
 *     tambien se hace, en `vmProvisioning.transferVm`; esto es lo que pasa si
 *     esa limpieza falla.)
 *
 * La cuarta es propia: sin `private_ip` no hay `/32` que meter en ningun set.
 * Una VM legacy -- con la publica configurada adentro del huesped-- no puede ser
 * miembro util, y ademas seria activamente danina: meteria una direccion PUBLICA
 * en el set de una VM NAT, y como `@internos` no la contiene, la respuesta
 * quedaria marcada por `premark` y se irian por el tunel. Un acceso que anda o
 * no segun la topologia es peor que uno que no anda.
 *
 * Devuelve `{ [vpcNetworkId]: [vmId, ...] }` -- las redes, no los pares. El
 * emparejado lo hace el generador, que es puro y se puede probar sin base.
 */
async function membresiasParaFirewall (trx = db) {
  const filas = await trx('vpc_network_vms')
    .join('vpc_networks', 'vpc_networks.id', 'vpc_network_vms.vpc_network_id')
    .join('vms', 'vms.id', 'vpc_network_vms.vm_id')
    .join('users', 'users.id', 'vpc_networks.owner_user_id')
    .where('vpc_networks.enabled', true)
    .andWhere('users.status', 'active')
    .whereRaw('vpc_networks.owner_user_id = vms.owner_user_id')
    .whereNotNull('vms.private_ip')
    .select('vpc_network_vms.vpc_network_id', 'vpc_network_vms.vm_id')

  const porRed = {}
  for (const f of filas) {
    ;(porRed[f.vpc_network_id] ||= []).push(f.vm_id)
  }
  return porRed
}

/**
 * Los pares de direcciones privadas que HOY siguen habilitados para un dueno.
 *
 * Sirve para no cortar de mas al sacar una maquina de una red: si otra red del
 * mismo dueno sigue uniendo a esas dos, la sesion viva es legitima y tirarla es
 * dano gratuito. Ver `vpcNetworks.eliminarRed` y el PATCH de la ruta.
 *
 * La clave de un par es la de `clavePar`: ordenada, para que "a con b" y "b con
 * a" sean la misma entrada.
 */
async function paresVigentes (ownerUserId, trx = db) {
  const filas = await trx('vpc_network_vms')
    .join('vpc_networks', 'vpc_networks.id', 'vpc_network_vms.vpc_network_id')
    .join('vms', 'vms.id', 'vpc_network_vms.vm_id')
    .join('users', 'users.id', 'vpc_networks.owner_user_id')
    .where('vpc_networks.enabled', true)
    .andWhere('users.status', 'active')
    .andWhere('vpc_networks.owner_user_id', ownerUserId)
    .whereRaw('vpc_networks.owner_user_id = vms.owner_user_id')
    .whereNotNull('vms.private_ip')
    .select('vpc_network_vms.vpc_network_id', 'vms.private_ip')

  const porRed = {}
  for (const f of filas) (porRed[f.vpc_network_id] ||= []).push(f.private_ip)

  const vigentes = new Set()
  for (const ips of Object.values(porRed)) {
    for (const a of ips) {
      for (const b of ips) {
        if (a !== b) vigentes.add(clavePar(a, b))
      }
    }
  }
  return vigentes
}

/** Clave estable de un par, sin importar el orden en que venga. */
function clavePar (a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

/** Todos los pares distintos de una lista de direcciones, como `[a, b]`. */
function paresDe (ips) {
  const unicas = [...new Set(ips.filter(Boolean))]
  const pares = []
  for (let i = 0; i < unicas.length; i++) {
    for (let j = i + 1; j < unicas.length; j++) pares.push([unicas[i], unicas[j]])
  }
  return pares
}

module.exports = {
  membresiasParaFirewall,
  paresVigentes,
  clavePar,
  paresDe
}
