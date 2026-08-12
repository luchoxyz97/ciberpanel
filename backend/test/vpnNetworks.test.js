'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

/**
 * Carga `vpnNetworks` con la base y los tres motores sustituidos, pisando
 * `require.cache` antes de requerirlo y restaurandolo despues. Misma tecnica que
 * `mailQueue.test.js`, y por el mismo motivo: sin esto haria falta una base, un
 * WireGuard y un nftables de verdad para probar lo unico que importa de este
 * modulo, que es el ORDEN en que hace las cosas.
 *
 * `orden` es el registro compartido: cada operacion anota su nombre al ocurrir, y
 * los tests afirman sobre la secuencia. Es la unica forma de comprobar "esto pasa
 * ANTES que aquello", que aca no es una preferencia sino lo que hace que el
 * teardown no pierda datos.
 */
function cargarVpnNetworks ({ orden, peers = [], vms = [], settle = async () => null }) {
  const rutas = {
    knex: require.resolve('../src/db/knex'),
    billing: require.resolve('../src/services/billing'),
    wg: require.resolve('../src/services/wgEngine'),
    net: require.resolve('../src/services/networkEngine'),
    servicio: require.resolve('../src/services/vpnNetworks')
  }
  const previos = Object.fromEntries(
    Object.entries(rutas).map(([k, ruta]) => [k, require.cache[ruta]])
  )
  const falso = (ruta, exports) => {
    require.cache[ruta] = { id: ruta, filename: ruta, path: ruta, loaded: true, children: [], paths: [], exports }
  }

  const quitados = []
  const chain = (tabla) => ({
    where: () => chain(tabla),
    join: () => chain(tabla),
    leftJoin: () => chain(tabla),
    select: () => chain(tabla),
    orderBy: () => chain(tabla),
    pluck: async () => { orden.push('leer peers'); return peers },
    del: async () => { orden.push('borrar la fila'); return 1 },
    then: (resolve, reject) => {
      orden.push('leer vms')
      return Promise.resolve(vms).then(resolve, reject)
    }
  })

  falso(rutas.knex, (tabla) => chain(tabla))
  falso(rutas.billing, {
    settleVpnNetwork: async (id) => { orden.push('cerrar el cobro'); return settle(id) }
  })
  falso(rutas.wg, {
    removePeer: async (clave, iface) => {
      orden.push(`quitar peer ${clave} de ${iface}`)
      quitados.push({ clave, iface })
      if (clave === 'rompe') throw new Error('wg no responde')
    }
  })
  falso(rutas.net, {
    syncAllRules: async () => { orden.push('regenerar el firewall') },
    cortarAccesoVpn: async (subnet, ips) => { orden.push(`cortar ${subnet} -> ${ips.join(',')}`) }
  })
  delete require.cache[rutas.servicio]

  try {
    const servicio = require('../src/services/vpnNetworks')
    servicio.__quitados = quitados
    return servicio
  } finally {
    for (const [k, ruta] of Object.entries(rutas)) {
      if (previos[k]) require.cache[ruta] = previos[k]
      else delete require.cache[ruta]
    }
    delete require.cache[rutas.servicio]
  }
}

const RED = { id: 10, name: 'vpntest', subnet_cidr: '10.9.0.0/24', interface: 'wg2' }

test('cierra el cobro y lee peers y VMs ANTES de borrar la fila', async () => {
  const orden = []
  const servicio = cargarVpnNetworks({
    orden,
    peers: ['clave1'],
    vms: [{ id: 77, private_ip: '172.20.0.9', ip_address: null }]
  })

  await servicio.eliminarRed(RED)

  // Las tres lecturas dependen de la fila: `settleVpnNetwork` la necesita para
  // saber la tarifa y hasta cuando estaba cobrada, y los peers y las VMs se van
  // por CASCADE. Cualquiera de ellas despues del `del()` devuelve vacio, y el
  // sintoma seria silencioso: horas sin cobrar y peers vivos en el kernel.
  const borrado = orden.indexOf('borrar la fila')
  assert.ok(orden.indexOf('cerrar el cobro') < borrado)
  assert.ok(orden.indexOf('leer peers') < borrado)
  assert.ok(orden.indexOf('leer vms') < borrado)
})

test('saca del kernel a TODOS los peers aunque uno falle', async () => {
  const orden = []
  const servicio = cargarVpnNetworks({ orden, peers: ['a', 'rompe', 'z'] })

  const r = await servicio.eliminarRed(RED)

  // Cortar en el primer error dejaria peers vivos que ya no figuran en ninguna
  // pantalla: acceso concedido sin una fila que lo explique.
  assert.deepEqual(servicio.__quitados.map(q => q.clave), ['a', 'rompe', 'z'])
  assert.equal(servicio.__quitados[0].iface, 'wg2')
  assert.equal(r.peers, 3)
})

test('un cobro que falla no aborta una baja ya consumada', async () => {
  const orden = []
  const servicio = cargarVpnNetworks({
    orden,
    peers: ['clave1'],
    settle: async () => { throw new Error('la base no responde') }
  })

  await servicio.eliminarRed(RED)

  // Mismo criterio que `deleteVm`: quien llama ya dio la baja por hecha, y un
  // problema de facturacion no puede dejar la red a medio desarmar.
  assert.ok(orden.includes('borrar la fila'))
  assert.ok(orden.includes('regenerar el firewall'))
})

test('corta los flujos vivos con la subred y las dos direcciones de cada VM', async () => {
  const orden = []
  const servicio = cargarVpnNetworks({
    orden,
    vms: [{ id: 77, private_ip: '172.20.0.9', ip_address: '38.180.185.99' }]
  })

  await servicio.eliminarRed(RED)

  // Las dos: una VM con IP publica es alcanzable por las dos direcciones, y
  // cortar una sola deja la mitad de las conexiones establecidas en pie.
  assert.ok(orden.includes('cortar 10.9.0.0/24 -> 172.20.0.9,38.180.185.99'))
  assert.ok(orden.indexOf('regenerar el firewall') < orden.indexOf('cortar 10.9.0.0/24 -> 172.20.0.9,38.180.185.99'))
})
