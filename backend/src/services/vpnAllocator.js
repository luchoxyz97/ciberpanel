'use strict'

const db = require('../db/knex')
const config = require('../config')
const { ApiError } = require('../utils/errors')
const { ipToInt, intToIp, parseCidr } = require('./privateIpAllocator')

/**
 * Reparto del espacio de direcciones de la VPN, en dos niveles: un bloque por
 * red (`vpn_networks.subnet_cidr`) y una direccion por peer dentro de ese
 * bloque (`vpn_peers.address`).
 *
 * La aritmetica de IPs se IMPORTA de `privateIpAllocator`, no se reescribe. Esa
 * es la que ya tiene resuelto que los operadores bitwise de JavaScript trabajan
 * sobre int32 CON SIGNO, y que sin cerrar con `>>> 0` cualquier red con el
 * primer octeto >= 128 sale negativa. El default de la VPN es `10.9.0.0/16`, o
 * sea que el problema NO se manifestaria aca -- y ese es justamente el motivo
 * para no tener una segunda copia de esas cuentas: una copia rota en 10.x
 * parece correcta hasta el dia que alguien configure `VPN_CIDR=172.30.0.0/16`.
 *
 * En WireGuard NO hay gateway: el ruteo lo define `AllowedIPs`, no una direccion
 * de siguiente salto. Por eso no se reserva una direccion de gateway por red --
 * la unica reservada en todo el pool es la de la interfaz del host.
 */

/** La direccion de la interfaz del host: primera utilizable de todo el pool. */
function hostAddress () {
  return intToIp(parseCidr(config.network.vpn.cidr).network + 1)
}

/** `10.9.0.1/16`, tal como va en el `[Interface]` de wg2.conf. */
function hostAddressCidr () {
  const prefix = config.network.vpn.cidr.split('/')[1]
  return `${hostAddress()}/${prefix}`
}

/**
 * El primer bloque libre de `config.network.vpn.cidr`, del tamano de
 * `networkPrefix`.
 *
 * `forUpdate()` por el mismo motivo documentado en `privateIpAllocator.js:60`:
 * sin el, dos altas simultaneas leen el mismo conjunto de subredes ocupadas,
 * eligen la misma y la segunda revienta contra el UNIQUE de
 * `vpn_networks.subnet_cidr` con un ER_DUP_ENTRY crudo, en vez de tomar la
 * siguiente libre.
 */
async function allocateNetworkSubnet (trx = db) {
  const { cidr, networkPrefix } = config.network.vpn
  const poolPrefix = Number(cidr.split('/')[1])

  if (!Number.isInteger(networkPrefix) || networkPrefix < poolPrefix || networkPrefix > 30) {
    throw new Error(
      `VPN_NETWORK_PREFIX=/${networkPrefix} no es valido para VPN_CIDR=${cidr}: ` +
      `tiene que estar entre /${poolPrefix} y /30`
    )
  }

  const pool = parseCidr(cidr)
  const blockSize = 2 ** (32 - networkPrefix)

  // Los rangos ocupados como PARES DE ENTEROS, no como texto.
  //
  // Esto antes comparaba el string del CIDR candidato contra un Set de los
  // `subnet_cidr` existentes, y funcionaba solo mientras todas las redes tenian
  // exactamente el mismo prefijo. En cuanto `VPN_NETWORK_PREFIX` cambia -- que es
  // justo lo que hay que poder hacer para ampliar la capacidad por red-- la
  // comparacion por igualdad deja de ver los solapamientos: con `10.9.0.0/28`
  // ocupado y el prefijo en /24, el candidato `10.9.0.0/24` NO esta en el
  // conjunto, se entrega, y quedan dos redes de dos usuarios distintos
  // superpuestas. El UNIQUE de `subnet_cidr` tampoco lo atrapa, porque los dos
  // textos son distintos.
  //
  // El sintoma seria el peor de todos: direcciones que se pisan y reglas de
  // firewall que le dan a la red de uno acceso a las VMs del otro, sin ningun
  // error en el medio. Es el mismo perfil que dejar los sets vivos tras un
  // `nft flush`, que ya fue una fuga entre usuarios en esta misma VPN.
  const ocupados = (await trx('vpn_networks').forUpdate().pluck('subnet_cidr'))
    .map((texto) => {
      const { network, broadcast } = parseCidr(texto)
      return { inicio: network, fin: broadcast }
    })

  const solapa = (inicio, fin) => ocupados.some((o) => inicio <= o.fin && o.inicio <= fin)

  for (let base = pool.network; base + blockSize - 1 <= pool.broadcast; base += blockSize) {
    if (!solapa(base, base + blockSize - 1)) return `${intToIp(base)}/${networkPrefix}`
  }

  throw ApiError.conflict(
    `No quedan bloques /${networkPrefix} libres en ${cidr}: ya hay ${ocupados.length} redes VPN`
  )
}

/**
 * La primera direccion libre dentro del bloque de una red.
 *
 * Se excluyen la direccion de red y la de broadcast del bloque. Estrictamente
 * no harian falta -- el host tiene todo el pool en una sola interfaz, asi que
 * el bloque no es un dominio de difusion propio-- pero respetarlas es lo que
 * permite mover una red a su propia interfaz mas adelante sin renumerar a
 * nadie. En un /28 quedan 14 integrantes.
 */
async function allocatePeerAddress (network, trx = db) {
  if (!network || !network.subnet_cidr) {
    throw ApiError.badRequest('La red VPN no tiene subnet_cidr asignado')
  }

  const { network: base, broadcast } = parseCidr(network.subnet_cidr)
  const hostInt = ipToInt(hostAddress())

  // Solo los peers de ESTA red: las direcciones de otra red pertenecen a otro
  // bloque y no pueden colisionar, asi que traerlas seria leer la tabla entera
  // para nada. `forUpdate` por el mismo motivo que arriba.
  const usadas = new Set(
    await trx('vpn_peers').where({ vpn_network_id: network.id }).forUpdate().pluck('address')
  )

  for (let candidata = base + 1; candidata < broadcast; candidata++) {
    // Cae dentro del primer bloque del pool, que es donde vive la interfaz.
    if (candidata === hostInt) continue
    const ip = intToIp(candidata)
    if (!usadas.has(ip)) return ip
  }

  throw ApiError.conflict(
    `La red "${network.name}" (${network.subnet_cidr}) no tiene direcciones libres para otro integrante`
  )
}

/**
 * Cuantos integrantes entran en el bloque de UNA red concreta.
 *
 * Se deriva del `subnet_cidr` de la red y no del prefijo de la configuracion,
 * por dos motivos que solo se notan cuando el prefijo cambia:
 *
 * 1. Desde que se pueden ampliar las redes, conviven bloques de tamaños
 *    distintos. Con el prefijo global, una red vieja `/28` reportaria la
 *    capacidad de un `/24`: el panel dejaria intentar el integrante 15 y el alta
 *    moriria contra el 409 de `allocatePeerAddress`, que es el peor lugar para
 *    enterarse.
 * 2. La direccion de la interfaz del host cae DENTRO del primer bloque del pool
 *    (`10.9.0.1` en `10.9.0.0/28`) y `allocatePeerAddress` la saltea, asi que
 *    esa red admite uno menos que las demas. Antes no se descontaba y el panel
 *    prometia 14 donde entraban 13.
 */
function capacityForNetwork (subnetCidr) {
  const { network, broadcast } = parseCidr(subnetCidr)
  const hostInt = ipToInt(hostAddress())
  // -2 por la direccion de red y la de broadcast del bloque.
  const utilizables = broadcast - network - 1
  const contieneLaInterfaz = hostInt > network && hostInt < broadcast
  return Math.max(0, utilizables - (contieneLaInterfaz ? 1 : 0))
}

/**
 * La capacidad de una red NUEVA, con el prefijo configurado hoy. Solo sirve para
 * anticiparle al usuario cuanto va a entrar antes de crearla: para una red que
 * ya existe hay que usar `capacityForNetwork`, que mira su bloque real.
 */
function capacityPerNetwork () {
  return 2 ** (32 - config.network.vpn.networkPrefix) - 2
}

module.exports = {
  allocateNetworkSubnet,
  allocatePeerAddress,
  hostAddress,
  hostAddressCidr,
  capacityForNetwork,
  capacityPerNetwork,
  ipToInt,
  intToIp,
  parseCidr
}
