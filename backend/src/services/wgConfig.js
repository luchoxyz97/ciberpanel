'use strict'

const QRCode = require('qrcode')

const db = require('../db/knex')
const config = require('../config')
const secretBox = require('./secretBox')
const wgEngine = require('./wgEngine')

/**
 * El archivo `.conf` que baja el integrante de una VPN, y su QR.
 *
 * `AllowedIPs` del lado del CLIENTE es ruteo, no permiso: dice que destinos
 * mete el cliente por el tunel. Quien decide a que se llega de verdad es
 * nftables (ver nftGenerator). Por eso se emite la subred NAT COMPLETA en vez
 * de las /32 de cada VM: asi crear una VM NAT nueva no invalida los .conf ya
 * repartidos, y el firewall sigue siendo el unico que define el alcance real.
 *
 * Las VMs con IP publica dedicada si van una por una: son /32 sueltas y no hay
 * ninguna subred que las agrupe sin meter en el tunel media internet.
 */

/** Los destinos que el cliente debe rutear por el tunel, para un dueno dado. */
async function allowedIpsFor (ownerUserId) {
  const natSubnets = await db('network_bridges')
    .where({ mode: 'nat_shared', enabled: true })
    .whereNotNull('subnet_cidr')
    .pluck('subnet_cidr')

  const dedicadas = await db('vms')
    .join('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .where('vms.owner_user_id', ownerUserId)
    .andWhere('network_bridges.mode', 'dedicated_ip')
    .whereNotNull('ip_pool.ip_address')
    .pluck('ip_pool.ip_address')

  return [...natSubnets, ...dedicadas.map(ip => `${ip}/32`)]
}

/**
 * El `.conf` de un peer.
 *
 * @param {object} peer fila de `vpn_peers`
 * @param {object} network fila de `vpn_networks`
 * @param {number} ownerUserId dueno de la red
 */
async function buildClientConfig (peer, network, ownerUserId) {
  const { endpointHost, listenPort, mtu, keepalive } = config.network.vpn
  const serverKey = await wgEngine.serverPublicKey(network.interface)
  const allowedIps = await allowedIpsFor(ownerUserId)

  const lineas = [
    '[Interface]',
    `PrivateKey = ${secretBox.open(peer.private_key_enc)}`,
    // /32 y no la subred de la red: los integrantes no se ven entre si, asi que
    // el cliente no debe considerar on-link al resto de su bloque -- si lo
    // hiciera, mandaria ARP/NDP al vacio en vez de descartar el paquete.
    `Address = ${peer.address}/32`,
    // El numero critico de todo esto. El tunel del cliente viaja ADENTRO de wg0
    // (MTU real del camino: 1400) y WireGuard agrega 60 bytes sobre IPv4. Sin
    // esta linea el cliente asume 1420, sus paquetes no entran, y como la ruta
    // no siempre falla queda el sintoma peor de todos: anda desde algunas redes
    // y desde otras se cuelga a mitad de una transferencia.
    `MTU = ${mtu}`,
    `DNS = ${config.infra.dnsServers.join(', ')}`,
    '',
    '[Peer]',
    `PublicKey = ${serverKey}`,
    `Endpoint = ${endpointHost}:${listenPort}`,
    // Sin destinos no hay tunel util, pero tampoco hay que emitir un
    // `AllowedIPs` vacio: wg-quick lo rechaza y el usuario ve un error de
    // sintaxis en vez de "todavia no tenes ninguna VM".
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
