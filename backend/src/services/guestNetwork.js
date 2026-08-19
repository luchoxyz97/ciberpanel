'use strict'

/**
 * Punto unico para aplicar la red del panel ADENTRO de una VM.
 *
 * Las dos familias necesitan lo mismo -- IP estatica, gateway on-link, MTU y
 * DNS-- pero por caminos que no se parecen en nada (PowerShell contra `ip` +
 * netplan/NetworkManager), asi que cada una tiene su modulo. Lo que se centraliza
 * aca es la ELECCION, para que los llamadores no tengan que repetir el
 * `if (os_family === 'windows')` y no puedan olvidarse de una de las dos.
 *
 * El canal en los dos casos es el qemu-guest-agent sobre virtio-serial, que
 * funciona sin red. Eso es lo que permite reparar justamente a una VM que se
 * quedo sin red -- por ejemplo la que acaba de cambiar de bridge y arranco con
 * la configuracion vieja.
 */

const linuxNetwork = require('./linuxNetwork')
const windowsNetwork = require('./windowsNetwork')

function driverFor (osFamily) {
  return osFamily === 'windows' ? windowsNetwork : linuxNetwork
}

/**
 * @param {string} domain nombre del dominio libvirt
 * @param {'linux'|'windows'|'unknown'} osFamily
 * @param {{ipAddress:string, prefixLen:number, gatewayIp:string, mtu:number, dnsServers:string[]}} params
 */
function ensureNetwork (domain, osFamily, params, opts) {
  return driverFor(osFamily).ensureNetwork(domain, params, opts)
}

function ensureNetworkInBackground (domain, osFamily, params) {
  return driverFor(osFamily).ensureNetworkInBackground(domain, params)
}

/**
 * Que tiene puesto el huesped ahora mismo: `{ip, gateway, gatewayObservado}`.
 *
 * `gateway` es `null` cuando el agente contesta pero no se pudo sondear, y todo
 * el objeto es `null` cuando el agente no contesta. Son tres respuestas
 * distintas -- "esta", "no esta", "no se sabe"-- y confundirlas es justo lo que
 * hacia que una VM sin puerta de enlace pasara por sana.
 *
 * @param {{ipAddress:string, gatewayIp:string|null}} params
 */
function estadoDeRed (domain, osFamily, params, opts) {
  return driverFor(osFamily).estadoDeRed(domain, params, opts)
}

/**
 * Que puerta de enlace va ADENTRO del huesped.
 *
 * La regla vive aca, con el resto de lo que decide que se le escribe a una VM,
 * porque la tienen que contestar igual el alta, la reinstalacion, la ficha y la
 * barra de progreso. Estaba copiada en cada uno de esos lugares y la copia que
 * se olvida de un caso no falla: configura una VM con la puerta de enlace de
 * otro modo de red y la deja sin salida, con el panel mostrando todo bien.
 *
 * La invariante que la hace tan corta: una VM `nat_shared` SIEMPRE tiene privada
 * y sale por el gateway de SU BRIDGE; una legacy `dedicated_ip` nunca la tiene y
 * sale por el del pool.
 */
function gatewayDelHuesped ({ privateIp, gateway, bridgeGateway }) {
  return (privateIp ? (bridgeGateway || gateway) : (gateway || bridgeGateway)) || null
}

module.exports = { ensureNetwork, ensureNetworkInBackground, estadoDeRed, gatewayDelHuesped, driverFor }
