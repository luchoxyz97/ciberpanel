'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const vpcMembership = require('../src/services/vpcMembership')

/**
 * El borrado de una red interna y el predicado que lo autoriza.
 *
 * Misma tecnica que `vpnNetworks.test.js`: se pisa `require.cache` para cargar el
 * servicio con la base y el motor de red falsos, y `orden` registra cada
 * operacion al ocurrir. Sin esto haria falta una base y un nftables de verdad
 * para probar lo unico que importa de este modulo, que es el ORDEN -- leer los
 * miembros ANTES de que el CASCADE se los lleve, y cortar los flujos DESPUES de
 * rehacer las reglas.
 */
function cargarVpcNetworks ({ orden, vms = [], vigentes = new Set(), corteRompe = false }) {
  const rutas = {
    knex: require.resolve('../src/db/knex'),
    net: require.resolve('../src/services/networkEngine'),
    membership: require.resolve('../src/services/vpcMembership'),
    servicio: require.resolve('../src/services/vpcNetworks')
  }
  const previos = Object.fromEntries(
    Object.entries(rutas).map(([k, ruta]) => [k, require.cache[ruta]])
  )
  const falso = (ruta, exports) => {
    require.cache[ruta] = { id: ruta, filename: ruta, path: ruta, loaded: true, children: [], paths: [], exports }
  }

  const cortados = []
  const chain = () => ({
    where: () => chain(),
    whereNotExists: () => chain(),
    join: () => chain(),
    select: () => chain(),
    orderBy: () => chain(),
    del: async () => { orden.push('borrar la fila'); return 1 },
    then: (resolve, reject) => {
      orden.push('leer miembros')
      return Promise.resolve(vms).then(resolve, reject)
    }
  })

  falso(rutas.knex, () => chain())
  falso(rutas.net, {
    syncAllRules: async () => { orden.push('regenerar el firewall') },
    cortarAccesoInterno: async (pares) => {
      orden.push(`cortar ${pares.map(p => p.join('-')).join(' ')}`)
      if (corteRompe) throw new Error('conntrack no responde')
      cortados.push(...pares)
    }
  })
  // El emparejado y la clave son logica pura: se usan los de verdad. Lo unico
  // que se sustituye es la consulta, que necesitaria base.
  falso(rutas.membership, {
    ...vpcMembership,
    paresVigentes: async () => vigentes
  })
  delete require.cache[rutas.servicio]

  try {
    const servicio = require('../src/services/vpcNetworks')
    servicio.__cortados = cortados
    return servicio
  } finally {
    for (const [k, ruta] of Object.entries(rutas)) {
      if (previos[k]) require.cache[ruta] = previos[k]
      else delete require.cache[ruta]
    }
    delete require.cache[rutas.servicio]
  }
}

const RED = { id: 10, name: 'Red interna', owner_user_id: 3 }

test('lee los miembros ANTES de borrar la fila, y corta DESPUES de regenerar', async () => {
  const orden = []
  const servicio = cargarVpcNetworks({
    orden,
    vms: [{ id: 1, private_ip: '172.20.0.5' }, { id: 2, private_ip: '172.20.0.6' }]
  })

  await servicio.eliminarRed(RED)

  // Leer despues del `del()` devolveria vacio: las membresias se van por CASCADE
  // y son la unica lista de que flujos hay que cortar.
  assert.ok(orden.indexOf('leer miembros') < orden.indexOf('borrar la fila'), orden.join(' | '))
  // Y cortar antes de regenerar dejaria una ventana en la que la conexion se
  // vuelve a abrir: las reglas viejas todavia la aceptan.
  assert.ok(orden.indexOf('regenerar el firewall') < orden.findIndex(o => o.startsWith('cortar')), orden.join(' | '))
})

test('devuelve cuantas maquinas tenia, para la bitacora', async () => {
  const servicio = cargarVpcNetworks({
    orden: [],
    vms: [{ id: 1, private_ip: '172.20.0.5' }, { id: 2, private_ip: '172.20.0.6' }]
  })
  assert.deepEqual(await servicio.eliminarRed(RED), { vms: 2 })
})

test('corta los pares que quedaron sin red, en los dos sentidos', async () => {
  const orden = []
  const servicio = cargarVpcNetworks({
    orden,
    vms: [{ id: 1, private_ip: '172.20.0.5' }, { id: 2, private_ip: '172.20.0.6' }]
  })

  await servicio.eliminarRed(RED)

  assert.deepEqual(servicio.__cortados, [['172.20.0.5', '172.20.0.6']])
  // Los dos sentidos los aplica `networkEngine.cortarAccesoInterno`, que recibe
  // el par una sola vez: conntrack indexa por el tuple ORIGINAL, y cualquiera de
  // las dos maquinas pudo haber iniciado la conexion viva.
})

test('NO corta un par que otra red interna del mismo dueño sigue uniendo', async () => {
  // Es la diferencia entre "aplicar el cambio" y "romper lo que no se pidio
  // romper": si el dueño tiene una segunda red que junta a las mismas dos
  // maquinas, la sesion viva sigue siendo legitima.
  const servicio = cargarVpcNetworks({
    orden: [],
    vms: [{ id: 1, private_ip: '172.20.0.5' }, { id: 2, private_ip: '172.20.0.6' }],
    vigentes: new Set([vpcMembership.clavePar('172.20.0.5', '172.20.0.6')])
  })

  await servicio.eliminarRed(RED)
  assert.deepEqual(servicio.__cortados, [])
})

test('una red de un solo miembro no genera ningun corte', async () => {
  const servicio = cargarVpcNetworks({ orden: [], vms: [{ id: 1, private_ip: '172.20.0.5' }] })
  await servicio.eliminarRed(RED)
  assert.deepEqual(servicio.__cortados, [])
})

test('un corte que falla no convierte una baja consumada en un error', async () => {
  // La fila ya no esta. Un `conntrack` que no responda no puede hacer fracasar
  // la operacion: lo que importa -- que no se puedan abrir conexiones NUEVAS--
  // ya lo garantiza el ruleset regenerado, que corrio antes. Lo que quede vivo
  // se cierra solo cuando la conexion termine.
  const orden = []
  const servicio = cargarVpcNetworks({
    orden,
    corteRompe: true,
    vms: [{ id: 1, private_ip: '172.20.0.5' }, { id: 2, private_ip: '172.20.0.6' }]
  })

  assert.deepEqual(await servicio.eliminarRed(RED), { vms: 2 })
  assert.ok(orden.includes('borrar la fila'))
  assert.ok(orden.includes('regenerar el firewall'))
  assert.ok(orden.some(o => o.startsWith('cortar')), 'ni siquiera se intento el corte')
})

// --- Emparejado --------------------------------------------------------------

test('clavePar no depende del orden', () => {
  assert.equal(
    vpcMembership.clavePar('172.20.0.9', '172.20.0.5'),
    vpcMembership.clavePar('172.20.0.5', '172.20.0.9')
  )
})

test('paresDe no repite, no se empareja consigo misma y descarta lo vacio', () => {
  const pares = vpcMembership.paresDe(['172.20.0.5', '172.20.0.6', '172.20.0.5', null, '172.20.0.7'])
  assert.equal(pares.length, 3)
  for (const [a, b] of pares) assert.notEqual(a, b)
  const claves = new Set(pares.map(([a, b]) => vpcMembership.clavePar(a, b)))
  assert.equal(claves.size, 3)
})
