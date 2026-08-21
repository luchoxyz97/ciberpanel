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
 * Que puerta de enlace va ADENTRO del huesped: la de su bridge.
 *
 * Tenia dos ramas y un parametro mas. La otra era la de las VMs con IP publica
 * dedicada, que salian por el gateway del pool en vez del bridge --- y el pool
 * se fue entero con la poda. Con un solo modo de red, la regla es una linea.
 *
 * Sigue siendo una funcion y no `net.bridge_gateway` escrito en cada lado
 * porque la tienen que contestar igual el alta, la reinstalacion, la ficha y la
 * barra de progreso, y una copia que se olvida de un caso no falla: configura la
 * VM con la puerta de enlace equivocada y la deja sin salida, con el panel
 * mostrando todo bien. Es exactamente lo que ya paso una vez.
 */
function gatewayDelHuesped ({ bridgeGateway }) {
  return bridgeGateway || null
}

module.exports = { ensureNetwork, ensureNetworkInBackground, estadoDeRed, gatewayDelHuesped, driverFor }
