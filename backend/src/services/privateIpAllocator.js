'use strict'

const db = require('../db/knex')
const config = require('../config')
const networkEngine = require('./networkEngine')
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

  // Las que soltaron una sesion hace poco. Se piden CON su fecha y no como un
  // set de "prohibidas": si al final no queda ninguna virgen, hay que poder
  // elegir la que lleva mas tiempo fria en vez de fallar.
  const frias = new Map(
    (await trx('ips_en_enfriamiento')
      .where('liberada_at', '>', trx.raw('DATE_SUB(NOW(), INTERVAL ? SECOND)', [SEGUNDOS_DE_ENFRIAMIENTO]))
      .select('ip', 'liberada_at'))
      .map((f) => [f.ip, new Date(f.liberada_at).getTime()])
  )

  let laMasFria = null
  for (let candidate = network + 1; candidate < broadcast; candidate++) {
    if (candidate === gatewayInt) continue
    const ip = intToIp(candidate)
    if (used.has(ip)) continue
    if (!frias.has(ip)) return ip
    // Candidata de ultimo recurso: la que se libero hace mas tiempo.
    if (!laMasFria || frias.get(ip) < laMasFria.desde) laMasFria = { ip, desde: frias.get(ip) }
  }

  // Todas las libres estan en enfriamiento. Es un caso real cuando el ciber esta
  // lleno y rotando rapido, y NO es un error: se entrega la mas vieja, pero se
  // vuelve a limpiar conntrack antes -- que es la medida que de verdad protege--
  // y se avisa, porque significa que el rango quedo chico para el ritmo de uso.
  if (laMasFria) {
    console.warn(`[red] ${subnetCidr}: todas las direcciones libres estan en enfriamiento; se entrega ${laMasFria.ip}, la mas vieja. El rango quedo chico para este ritmo de sesiones.`)
    await limpiarConntrackDe(laMasFria.ip)
    return laMasFria.ip
  }

  throw ApiError.conflict(`No quedan IPs privadas libres en ${subnetCidr}`)
}

/**
 * Cuanto tiempo una direccion no se vuelve a entregar despues de soltarla.
 *
 * Dos minutos y no dos horas: el enfriamiento es el respaldo, no la proteccion.
 * Con un rango /24 y sesiones de quince minutos, un enfriamiento largo agotaria
 * las direcciones antes que las sesiones, y quedarse sin direcciones es peor que
 * el riesgo que evita -- que ya lo cubre el flush de conntrack.
 */
const SEGUNDOS_DE_ENFRIAMIENTO = Number(config.network.enfriamientoIpSegundos) || 120

/**
 * Corta en conntrack todo lo que tenga que ver con una direccion, en los DOS
 * sentidos.
 *
 * Los dos y no solo `-s`: una conexion que la VM origino aparece con su privada
 * como origen, pero las respuestas en vuelo llegan con esa misma direccion como
 * DESTINO, y son justamente las que caerian adentro de la maquina del inquilino
 * siguiente.
 *
 * No lanza. Si `conntrack` no esta o falla, el enfriamiento sigue en pie y es
 * lo que evita la reasignacion inmediata: degradar a la segunda medida es mejor
 * que hacer fracasar el borrado de una VM que ya se destruyo.
 */
async function limpiarConntrackDe (ip) {
  await networkEngine.flushConntrack('-s', ip)
  await networkEngine.flushConntrack('-d', ip)
}

/**
 * Suelta una direccion: limpia conntrack y la manda a la cola de enfriamiento.
 *
 * El orden importa. Primero se corta lo que este vivo y RECIEN despues se marca
 * como fria: al reves habria una ventana en la que la direccion figura
 * disponible-pero-fria con sus conexiones todavia abiertas, y si en ese momento
 * el rango estuviera lleno, la rama de ultimo recurso se la entregaria a alguien.
 *
 * Va junto en la misma funcion -- y no como dos llamadas en `deleteVm`-- porque
 * son una sola operacion: quien libere una direccion desde otro lado no puede
 * olvidarse la mitad.
 */
async function liberarPrivateIp (ip, { networkBridgeId = null } = {}, trx = db) {
  if (!ip) return
  await limpiarConntrackDe(ip)
  // `onConflict().merge()`: una direccion esta fria o no lo esta. Si se libera
  // dos veces --un borrado que reintenta-- se actualiza la fecha, no se duplica.
  await trx('ips_en_enfriamiento')
    .insert({ ip, network_bridge_id: networkBridgeId, liberada_at: trx.fn.now() })
    .onConflict('ip')
    .merge({ liberada_at: trx.fn.now(), network_bridge_id: networkBridgeId })
}

/**
 * Saca de la cola lo que ya no sirve para nada.
 *
 * Sin esto la tabla crece para siempre: una direccion fria hace dos dias no
 * cambia ninguna decision, y la consulta de `allocatePrivateIp` ya las filtra
 * por fecha. Se corre desde el barrido periodico.
 */
async function purgarEnfriamiento (trx = db) {
  return trx('ips_en_enfriamiento')
    .where('liberada_at', '<', trx.raw('DATE_SUB(NOW(), INTERVAL ? SECOND)', [SEGUNDOS_DE_ENFRIAMIENTO * 10]))
    .del()
}

module.exports = {
  allocatePrivateIp,
  liberarPrivateIp,
  purgarEnfriamiento,
  ipToInt,
  intToIp,
  parseCidr,
  SEGUNDOS_DE_ENFRIAMIENTO
}
