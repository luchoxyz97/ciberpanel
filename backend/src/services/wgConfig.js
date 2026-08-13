'use strict'

const QRCode = require('qrcode')

const db = require('../db/knex')
const config = require('../config')
const secretBox = require('./secretBox')
const wgEngine = require('./wgEngine')
const networkSettings = require('./networkSettings')

/**
 * El archivo `.conf` que baja el integrante de una VPN, y su QR.
 *
 * `AllowedIPs` del lado del CLIENTE es ruteo, no permiso: dice que destinos mete
 * el cliente por el tunel. Quien decide a que se llega de verdad sigue siendo
 * nftables (ver nftGenerator); esto solo evita mandar por el tunel trafico que
 * el firewall va a descartar.
 *
 * El archivo se REGENERA a pedido, nunca se guarda: el endpoint, el MTU y la
 * lista de maquinas se arman en el momento. Por eso cambiar el alcance de una
 * red obliga a volver a bajarlo, y por eso mismo se puede volver a bajar.
 */

/**
 * Los destinos que el cliente debe rutear por el tunel: las maquinas que ESTA
 * red tiene autorizadas, una `/32` por maquina.
 *
 * Antes se emitia la subred NAT completa, para que crear una VM no invalidara
 * los `.conf` ya repartidos. Con el alcance por red eso dejo de tener sentido:
 * una VM nueva no queda autorizada sola -- hay que elegirla-- y esa eleccion ya
 * obliga a volver a bajar la configuracion. Emitir la subred entera solo lograba
 * que el cliente metiera al tunel trafico hacia maquinas que el firewall le iba
 * a descartar igual, y que un `traceroute` mintiera sobre el alcance real.
 */
async function allowedIpsFor (vpnNetworkId) {
  const vms = await db('vpn_network_vms')
    .join('vms', 'vms.id', 'vpn_network_vms.vm_id')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .where('vpn_network_vms.vpn_network_id', vpnNetworkId)
    .select('vms.private_ip', 'ip_pool.ip_address')

  return vms
    // La privada manda: una VM NAT se alcanza por su IP del bridge. Solo las
    // dedicadas no tienen una y se usa la publica.
    .map(vm => vm.private_ip || vm.ip_address)
    .filter(Boolean)
    .map(ip => `${ip}/32`)
    .sort()
}

/**
 * El `.conf` de un peer.
 *
 * @param {object} peer fila de `vpn_peers`
 * @param {object} network fila de `vpn_networks`
 */
async function buildClientConfig (peer, network) {
  const { listenPort, keepalive } = config.network.vpn
  // El endpoint y el MTU salen del PERFIL y no del `.env`, porque los dos
  // cambian con el modo de operacion y no con el despliegue: en un laboratorio
  // el `Endpoint` es la direccion de la casa -- normalmente un nombre de DNS
  // dinamico, que es justo lo que no se puede escribir una vez en una variable
  // de entorno y olvidarse-- y el MTU sube a 1420 porque ya no hay un wg0 debajo
  // comiendose 60 bytes. Con NULL en la base los dos caen al `.env`, asi que una
  // instalacion que no toco nada sigue emitiendo exactamente el mismo archivo.
  const { vpnEndpointHost: endpointHost, vpnMtu: mtu } = await networkSettings.getPerfilDeRed()
  const serverKey = await wgEngine.serverPublicKey(network.interface)
  const allowedIps = await allowedIpsFor(network.id)

  const lineas = [
    '[Interface]',
    `PrivateKey = ${secretBox.open(peer.private_key_enc)}`,
    // /32 y no la subred de la red: los integrantes no se ven entre si, asi que
    // el cliente no debe considerar on-link al resto de su bloque -- si lo
    // hiciera, mandaria ARP/NDP al vacio en vez de descartar el paquete.
    `Address = ${peer.address}/32`,
    // El numero critico de todo esto. En modo proveedor el tunel del cliente
    // viaja ADENTRO de wg0 (MTU real del camino: 1400) y WireGuard agrega 60
    // bytes sobre IPv4, de ahi los 1340. Sin esta linea el cliente asume 1420,
    // sus paquetes no entran, y como la ruta no siempre falla queda el sintoma
    // peor de todos: anda desde algunas redes y desde otras se cuelga a mitad de
    // una transferencia. En laboratorio no hay tunel debajo y 1420 es correcto,
    // pero el numero se sigue escribiendo: el default del cliente y el que
    // corresponde no tienen por que coincidir en el proximo host.
    `MTU = ${mtu}`,
    `DNS = ${config.infra.dnsServers.join(', ')}`,
    '',
    '[Peer]',
    `PublicKey = ${serverKey}`,
    `Endpoint = ${endpointHost}:${listenPort}`,
    // Una red sin maquinas elegidas no tiene destinos, pero tampoco hay que
    // emitir un `AllowedIPs` vacio: wg-quick lo rechaza y el usuario ve un error
    // de sintaxis en vez de entender que le falta elegir a que llega la red. El
    // `0.0.0.0/32` es un destino inexistente: el tunel levanta y no rutea nada.
    `AllowedIPs = ${allowedIps.length ? allowedIps.join(', ') : '0.0.0.0/32'}`,
    `PersistentKeepalive = ${keepalive}`
  ]

  return { text: lineas.join('\n') + '\n', allowedIps }
}

/** Nombre de archivo seguro: wg-quick usa el nombre como nombre de interfaz. */
function fileNameFor (network, peer) {
  // NFD + borrar los diacriticos combinantes: "Ñoño" -> "Nono", no "N-o-o".
  const limpio = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9_-]/g, '-')
  // wg-quick exige `^[a-zA-Z0-9_=+.-]{1,15}$` para el nombre de interfaz, o sea
  // 15 caracteres contando todo. Se recorta para que el archivo bajado sirva
  // tal cual en Linux, no solo en las apps de escritorio y movil.
  return `${limpio(network.name).slice(0, 7)}-${limpio(peer.label).slice(0, 7)}`.slice(0, 15) + '.conf'
}

/** El mismo texto del .conf como PNG en base64, para mostrarlo en el panel. */
async function buildQr (confText) {
  return QRCode.toDataURL(confText, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 320
  })
}

module.exports = { buildClientConfig, buildQr, fileNameFor, allowedIpsFor }
