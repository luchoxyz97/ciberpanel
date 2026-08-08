'use strict'

const db = require('../db/knex')
const { ApiError } = require('../utils/errors')

/**
 * Asignacion secuencial de IPs privadas dentro del `subnet_cidr` de un bridge
 * `nat_shared` (ej. 172.20.0.0/24 para `vmlan`). No hay DHCP: cada VM recibe su
 * IP por cloud-init estatico, y esta funcion solo reserva el valor en
 * `vms.private_ip` (UNIQUE) antes de que exista la fila.
 *
 * Sin dependencia externa de CIDR: la subred de esta fase siempre es un /24,
 * pero el parseo soporta cualquier prefijo IPv4.
 */

function ipToInt (ip) {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + Number(octet), 0) >>> 0
}

function intToIp (int) {
  return [24, 16, 8, 0].map(shift => (int >>> shift) & 0xff).join('.')
}

function parseCidr (cidr) {
  const [base, prefixStr] = cidr.split('/')
  const prefix = Number(prefixStr)
  const baseInt = ipToInt(base)
  const hostBits = 32 - prefix
  const size = 2 ** hostBits
  // El `>>> 0` de afuera del AND no es decorativo. `&` opera sobre int32 CON
  // SIGNO, asi que para cualquier red con el primer octeto >= 128 -- las
  // 172.16/12 y 192.168/16 de RFC1918 incluidas -- el resultado sale negativo,
  // mientras que `ipToInt` devuelve sin signo. Sin normalizar, comparar un
  // candidato de esta funcion contra `ipToInt(gatewayIp)` NUNCA da verdadero y
  // el allocator entrega la IP del gateway como si estuviera libre: paso de
  // verdad con 172.20.0.0/24, donde la primera VM NAT se llevo la 172.20.0.1.
  const network = (baseInt & (~0 << hostBits)) >>> 0
  return { network, size, broadcast: network + size - 1 }
}

/**
 * Primer host libre de la subred (excluye red, gateway y broadcast).
 *
 * Recibe la FILA de `network_bridges` tal como sale de la base, o sea en
 * snake_case. La firma anterior desestructuraba `{subnetCidr, gatewayIp}` y por
 * eso siempre veia `undefined`: cualquier alta en modo NAT moria con "El bridge
 * no tiene subnet_cidr configurado" sin importar como estuviera configurado el
 * bridge. Era codigo que nunca se habia ejercitado, porque hasta ahora el unico
 * bridge por defecto era el de IP dedicada.
 *
 * @param {{name:string, subnet_cidr:string, gateway_ip:string}} bridge fila de network_bridges
 */
async function allocatePrivateIp (bridge, trx = db) {
  const subnetCidr = bridge.subnet_cidr
  const gatewayIp = bridge.gateway_ip
  if (!subnetCidr) throw ApiError.badRequest(`El bridge "${bridge.name}" no tiene subnet_cidr configurado`)

  const { network, broadcast } = parseCidr(subnetCidr)
  const gatewayInt = ipToInt(gatewayIp)
  // `forUpdate` por el mismo motivo que la rama de IP dedicada: sin el, dos
  // altas simultaneas leen el mismo conjunto de IPs usadas, eligen la misma y la
  // segunda revienta contra el UNIQUE de `vms.private_ip` con un ER_DUP_ENTRY
  // crudo, en vez de tomar la siguiente libre.
  const used = new Set(await trx('vms').whereNotNull('private_ip').forUpdate().pluck('private_ip'))

  for (let candidate = network + 1; candidate < broadcast; candidate++) {
    if (candidate === gatewayInt) continue
    const ip = intToIp(candidate)
    if (!used.has(ip)) return ip
  }

  throw ApiError.conflict(`No quedan IPs privadas libres en ${subnetCidr}`)
}

module.exports = { allocatePrivateIp, ipToInt, intToIp, parseCidr }
