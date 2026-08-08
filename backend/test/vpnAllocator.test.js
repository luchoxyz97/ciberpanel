'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const config = require('../src/config')
const vpnAllocator = require('../src/services/vpnAllocator')

/**
 * Un `trx` de mentira: solo tiene que responder las dos consultas que hace el
 * allocator. Alcanza para probar la aritmetica, que es lo unico interesante --
 * el `forUpdate` protege contra concurrencia y eso no se prueba con un stub.
 */
function fakeTrx ({ subnets = [], addresses = [] } = {}) {
  return (tabla) => {
    const filas = tabla === 'vpn_networks' ? subnets : addresses
    const chain = {
      where: () => chain,
      forUpdate: () => chain,
      pluck: async () => filas
    }
    return chain
  }
}

/** Corre `fn` con otra configuracion de VPN y despues la restaura. */
async function conConfig (patch, fn) {
  const original = { ...config.network.vpn }
  Object.assign(config.network.vpn, patch)
  try {
    return await fn()
  } finally {
    Object.assign(config.network.vpn, original)
  }
}

test('las subredes se reparten consecutivas y sin solaparse', async () => {
  const asignadas = []
  for (let i = 0; i < 5; i++) {
    asignadas.push(await vpnAllocator.allocateNetworkSubnet(fakeTrx({ subnets: [...asignadas] })))
  }
  assert.deepEqual(asignadas, [
    '10.9.0.0/24', '10.9.1.0/24', '10.9.2.0/24', '10.9.3.0/24', '10.9.4.0/24'
  ])
})

test('se saltean las subredes ya ocupadas', async () => {
  const ocupadas = ['10.9.0.0/24', '10.9.1.0/24', '10.9.3.0/24']
  assert.equal(await vpnAllocator.allocateNetworkSubnet(fakeTrx({ subnets: ocupadas })), '10.9.2.0/24')
})

test('se agotan las subredes con un 409, no con un error crudo', async () => {
  await conConfig({ cidr: '10.9.0.0/28', networkPrefix: 30 }, async () => {
    // Un /28 da exactamente cuatro /30.
    const todas = ['10.9.0.0/30', '10.9.0.4/30', '10.9.0.8/30', '10.9.0.12/30']
    await assert.rejects(
      () => vpnAllocator.allocateNetworkSubnet(fakeTrx({ subnets: todas })),
      (err) => err.status === 409 && /No quedan bloques/.test(err.message)
    )
  })
})

test('la aritmetica funciona en 172.x, no solo en 10.x', async () => {
  // El motivo de este caso: los operadores bitwise de JavaScript dan int32 CON
  // SIGNO, asi que toda red con el primer octeto >= 128 sale negativa si no se
  // cierra con `>>> 0`. Con 10.x el bug es invisible -- es justo la trampa que
  // ya se llevo puesta la IP del gateway del bridge NAT una vez.
  await conConfig({ cidr: '172.30.0.0/16', networkPrefix: 28 }, async () => {
    const asignadas = []
    for (let i = 0; i < 3; i++) {
      asignadas.push(await vpnAllocator.allocateNetworkSubnet(fakeTrx({ subnets: [...asignadas] })))
    }
    assert.deepEqual(asignadas, ['172.30.0.0/28', '172.30.0.16/28', '172.30.0.32/28'])
    assert.equal(vpnAllocator.hostAddress(), '172.30.0.1')
  })

  await conConfig({ cidr: '192.168.50.0/24', networkPrefix: 28 }, async () => {
    assert.equal(await vpnAllocator.allocateNetworkSubnet(fakeTrx()), '192.168.50.0/28')
    assert.equal(vpnAllocator.hostAddress(), '192.168.50.1')
  })
})

test('un prefijo de red mas grande que el pool se rechaza', async () => {
  await conConfig({ cidr: '10.9.0.0/24', networkPrefix: 16 }, async () => {
    await assert.rejects(() => vpnAllocator.allocateNetworkSubnet(fakeTrx()), /no es valido/)
  })
})

/**
 * EL CASO QUE MOTIVO REESCRIBIR LA DETECCION DE OCUPADO.
 *
 * Mientras se comparaba el STRING del CIDR, ampliar el prefijo con redes ya
 * creadas entregaba bloques superpuestos: con `10.9.0.0/28` ocupado y el prefijo
 * en /24, el candidato `10.9.0.0/24` no figuraba en el conjunto de textos y se
 * entregaba igual. Quedaban dos redes de dos usuarios distintos pisandose las
 * direcciones, con el firewall autorizando a una contra las VMs de la otra, y
 * sin un solo error en el medio.
 */
test('un prefijo nuevo no puede solapar con los bloques que ya existen', async () => {
  const ocupadas = ['10.9.0.0/28', '10.9.0.16/28']
  const asignada = await vpnAllocator.allocateNetworkSubnet(fakeTrx({ subnets: ocupadas }))

  assert.notEqual(asignada, '10.9.0.0/24', 'no puede devolver el bloque que contiene a las dos viejas')
  assert.equal(asignada, '10.9.1.0/24', 'la primera libre es la siguiente que no toca ninguna')

  // Y la propiedad de verdad, mas alla del valor puntual: ningun rango entregado
  // se cruza con ningun rango previo.
  const { network: nuevoIni, broadcast: nuevoFin } = vpnAllocator.parseCidr(asignada)
  for (const vieja of ocupadas) {
    const { network: ini, broadcast: fin } = vpnAllocator.parseCidr(vieja)
    assert.ok(nuevoFin < ini || fin < nuevoIni, `${asignada} solapa con ${vieja}`)
  }
})

test('el prefijo achicado tampoco solapa: un /26 despues de un /24 ocupado', async () => {
  await conConfig({ networkPrefix: 26 }, async () => {
    const asignada = await vpnAllocator.allocateNetworkSubnet(fakeTrx({ subnets: ['10.9.0.0/24'] }))
    assert.equal(asignada, '10.9.1.0/26', 'arranca despues del /24 entero, no adentro')
  })
})

test('las direcciones de un peer salen del bloque de su red', async () => {
  const red = { id: 7, name: 'Oficina', subnet_cidr: '10.9.0.16/28' }
  const usadas = []
  for (let i = 0; i < 4; i++) {
    usadas.push(await vpnAllocator.allocatePeerAddress(red, fakeTrx({ addresses: [...usadas] })))
  }
  assert.deepEqual(usadas, ['10.9.0.17', '10.9.0.18', '10.9.0.19', '10.9.0.20'])
})

test('la direccion de la interfaz del host nunca se entrega', async () => {
  // La red del PRIMER bloque contiene 10.9.0.1, que es la direccion de wg2.
  const red = { id: 1, name: 'Primera', subnet_cidr: '10.9.0.0/28' }
  const primera = await vpnAllocator.allocatePeerAddress(red, fakeTrx())
  assert.equal(primera, '10.9.0.2', 'se salteo 10.9.0.1, que es la interfaz del host')
})

test('se excluyen la direccion de red y la de broadcast del bloque', async () => {
  const red = { id: 2, name: 'Chica', subnet_cidr: '10.9.0.16/28' }
  // 10.9.0.16 es la red y 10.9.0.31 el broadcast: quedan 14.
  const usadas = []
  for (let i = 0; i < 14; i++) {
    usadas.push(await vpnAllocator.allocatePeerAddress(red, fakeTrx({ addresses: [...usadas] })))
  }
  assert.equal(usadas[0], '10.9.0.17')
  assert.equal(usadas[13], '10.9.0.30')
  assert.equal(vpnAllocator.capacityForNetwork(red.subnet_cidr), 14)

  await assert.rejects(
    () => vpnAllocator.allocatePeerAddress(red, fakeTrx({ addresses: usadas })),
    (err) => err.status === 409 && /no tiene direcciones libres/.test(err.message)
  )
})

/**
 * La capacidad sale del bloque DE LA RED, no del prefijo de la configuracion.
 *
 * Con el prefijo global, una red vieja `/28` reportaria la capacidad de un
 * `/24`: el panel dejaria intentar el integrante 15 y el alta moriria contra el
 * 409 del allocator, que es el peor lugar para enterarse de un limite.
 */
test('la capacidad se deriva del bloque de cada red, no de la configuracion', () => {
  assert.equal(config.network.vpn.networkPrefix, 24, 'el default configurado')
  assert.equal(vpnAllocator.capacityForNetwork('10.9.5.0/24'), 254)
  assert.equal(vpnAllocator.capacityForNetwork('10.9.0.16/28'), 14, 'una red vieja conserva su tamaño')
  assert.equal(vpnAllocator.capacityForNetwork('10.9.0.64/26'), 62)
})

/**
 * El bloque que contiene la direccion de la interfaz admite UNO MENOS.
 *
 * `allocatePeerAddress` ya salteaba 10.9.0.1, pero la capacidad no lo descontaba:
 * el panel prometia 14 donde entraban 13, y el ultimo integrante fallaba con un
 * 409 sobre una red que la pantalla mostraba con lugar.
 */
test('la red que contiene la interfaz del host admite uno menos', () => {
  assert.equal(vpnAllocator.capacityForNetwork('10.9.0.0/28'), 13, 'el /28 con 10.9.0.1 adentro')
  assert.equal(vpnAllocator.capacityForNetwork('10.9.0.16/28'), 14, 'el siguiente, sin la interfaz')
  assert.equal(vpnAllocator.capacityForNetwork('10.9.0.0/24'), 253, 'el /24 que la contiene')
})

test('una red sin subnet_cidr da un 400, no un TypeError', async () => {
  await assert.rejects(
    () => vpnAllocator.allocatePeerAddress({ id: 1, name: 'rota' }, fakeTrx()),
    (err) => err.status === 400
  )
})

test('hostAddressCidr conserva el prefijo del pool', () => {
  assert.equal(vpnAllocator.hostAddressCidr(), '10.9.0.1/16')
})
