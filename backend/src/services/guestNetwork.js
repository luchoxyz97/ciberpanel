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

function hasExpectedIp (domain, osFamily, ipAddress) {
  return driverFor(osFamily).hasExpectedIp(domain, ipAddress)
}

module.exports = { ensureNetwork, ensureNetworkInBackground, hasExpectedIp, driverFor }
