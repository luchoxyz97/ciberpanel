'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { ipToInt, intToIp, parseCidr } = require('../src/services/privateIpAllocator')

/**
 * La rotación de direcciones privadas.
 *
 * Lo que se vigila acá no es "que reparta direcciones" sino la propiedad que
 * hace falta en un ciber y no hacía falta en un panel de hosting: **que la
 * sesión que empieza no reciba la dirección que acaba de soltar la anterior**.
 *
 * `allocatePrivateIp` habla con la base, así que se prueba con un `trx` de
 * mentira -- mismo enfoque que `trialAccounts.test.js`. Lo que importa es la
 * DECISIÓN, y esa es aritmética sobre tres listas: las usadas, las frías y el
 * rango.
 */

const BRIDGE = { name: 'ciberlan', subnet_cidr: '172.21.0.0/24', gateway_ip: '172.21.0.1' }

/**
 * Un `trx` que contesta lo que se le diga.
 *
 * `usadas` son las de `vms.private_ip`; `frias` es un objeto ip -> hace cuántos
 * segundos se liberó. El doble se arma mirando qué tabla se pide, que es lo
 * único que distingue las dos consultas del allocator.
 */
function trxCon ({ usadas = [], frias = {} } = {}) {
  return (tabla) => {
    if (tabla === 'vms') {
      return { whereNotNull: () => ({ forUpdate: () => ({ pluck: async () => usadas }) }) }
    }
    if (tabla === 'ips_en_enfriamiento') {
      const filas = Object.entries(frias).map(([ip, hace]) => ({
        ip, liberada_at: new Date(Date.now() - hace * 1000).toISOString()
      }))
      return { where: () => ({ select: async () => filas }) }
    }
    throw new Error(`tabla inesperada: ${tabla}`)
  }
}
trxCon.raw = () => 'RAW'

function conRaw (opts) {
  const trx = trxCon(opts)
  trx.raw = () => 'RAW'
  return trx
}

// El allocator se carga acá adentro para poder darle el doble.
const { allocatePrivateIp } = require('../src/services/privateIpAllocator')

test('sin nada usado entrega la primera del rango, salteando el gateway', async () => {
  const ip = await allocatePrivateIp(BRIDGE, conRaw())
  // La .1 es el gateway del host: entregarla deja a la VM sin salida y al host
  // con una dirección duplicada. Ya pasó una vez en el panel.
  assert.equal(ip, '172.21.0.2')
})

test('LA PROPIEDAD: no devuelve la que se acaba de soltar', async () => {
  // La 172.21.0.2 está libre --nadie la usa-- pero se liberó hace diez segundos.
  // "La primera libre" la entregaría, y con ella las conexiones del inquilino
  // anterior que todavía estén vivas en conntrack.
  const ip = await allocatePrivateIp(BRIDGE, conRaw({ frias: { '172.21.0.2': 10 } }))
  assert.equal(ip, '172.21.0.3')
})

test('una dirección que ya salió del enfriamiento vuelve a estar disponible', async () => {
  // El doble sólo devuelve las que el allocator pide (las de menos de 120 s), así
  // que una liberada hace mucho ni aparece: es exactamente lo que hace la
  // consulta real con su `DATE_SUB`.
  const ip = await allocatePrivateIp(BRIDGE, conRaw({ frias: {} }))
  assert.equal(ip, '172.21.0.2')
})

test('con todo lleno menos frías, entrega la MÁS VIEJA en vez de fallar', async () => {
  // Caso real con el ciber lleno y rotando rápido. Fallar acá sería negarle una
  // sesión a alguien teniendo direcciones disponibles; lo correcto es entregar
  // la que lleva más tiempo fría --- que además se vuelve a limpiar en conntrack
  // antes de salir.
  const usadas = []
  for (let i = 4; i <= 254; i++) usadas.push(`172.21.0.${i}`)
  const ip = await allocatePrivateIp(BRIDGE, conRaw({
    usadas,
    frias: { '172.21.0.2': 30, '172.21.0.3': 90 }
  }))
  // La .3 se liberó hace 90 s, la .2 hace 30: gana la más vieja.
  assert.equal(ip, '172.21.0.3')
})

test('sin ninguna libre, falla en vez de entregar una ocupada', async () => {
  const usadas = []
  for (let i = 2; i <= 254; i++) usadas.push(`172.21.0.${i}`)
  await assert.rejects(() => allocatePrivateIp(BRIDGE, conRaw({ usadas })), /No quedan IPs privadas libres/)
})

test('la aritmética de subred no se rompe con las redes privadas', () => {
  // `&` y `<<` operan sobre int32 CON SIGNO: cualquier red con el primer octeto
  // >= 128 --las 172.16/12 y 192.168/16 incluidas-- sale negativa sin el `>>> 0`.
  // Es el mismo pisotón que ya se pagó una vez acá.
  const { network, broadcast } = parseCidr('172.21.0.0/24')
  assert.equal(intToIp(network), '172.21.0.0')
  assert.equal(intToIp(broadcast), '172.21.0.255')
  assert.equal(ipToInt('172.21.0.1'), 2887057409)
  assert.equal(intToIp(ipToInt('192.168.1.1')), '192.168.1.1')
})
