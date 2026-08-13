'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { buildRulesetText } = require('../src/services/nftGenerator')

/**
 * Las redes internas (VPC) y el aislamiento este-oeste.
 *
 * Hasta el 2026-08-13 dos VMs del mismo dueño se veian entre si, en TODOS los
 * puertos, automaticamente. Desde este cambio hace falta que su dueño las meta
 * en la misma red interna. La propiedad que se prueba no es "el texto contiene
 * tal linea" sino la de verdad: **ninguna regla deja que una maquina alcance a
 * otra con la que no comparte una red interna vigente** -- ni de otro usuario,
 * ni del suyo propio.
 *
 * Todo esto vale porque el trafico VM-VM sube a L3 al host: cada huesped lleva
 * `/32` y su interfaz `<port isolated='yes'/>`, asi que dos vecinas no se
 * conmutan en el bridge y el paquete pasa por el hook `forward`. Sin esas dos
 * mitades estas reglas serian decorativas (ver `networkEngine.auditIsolation`).
 */

const BRIDGES = [
  { name: 'vmlan', mode: 'nat_shared', enabled: 1, subnet_cidr: '172.20.0.0/24', nat_gateway_ip: '38.244.199.186' },
  { name: 'wanip', mode: 'dedicated_ip', enabled: 1, subnet_cidr: null, nat_gateway_ip: null }
]

/**
 * El usuario 1 tiene TRES maquinas NAT (1, 2 y 3) y una legacy (5). El usuario 2
 * tiene la 4, con una privada CONTIGUA a las del usuario 1: si el generador
 * confundiera prefijos o metiera la subred entera, esa vecindad lo delata.
 */
const VMS = [
  { id: 1, name: 'web', owner_user_id: 1, bridge_mode: 'nat_shared', private_ip: '172.20.0.5', internet_egress: 1 },
  { id: 2, name: 'db', owner_user_id: 1, bridge_mode: 'nat_shared', private_ip: '172.20.0.6', internet_egress: 1 },
  { id: 3, name: 'cache', owner_user_id: 1, bridge_mode: 'nat_shared', private_ip: '172.20.0.7', internet_egress: 1 },
  { id: 4, name: 'ajena', owner_user_id: 2, bridge_mode: 'nat_shared', private_ip: '172.20.0.8', internet_egress: 1 },
  { id: 5, name: 'legacy', owner_user_id: 1, bridge_mode: 'dedicated_ip', ip_address: '38.180.185.99', internet_egress: 1 }
]

const FORWARDS = [{ vm_id: 1, protocol: 'tcp', private_port: 22, public_port: 22 }]
const VPN_CIDR = '10.9.0.0/16'

function generar (overrides = {}) {
  return buildRulesetText({
    tableName: 'vpscp',
    bridges: BRIDGES,
    vms: VMS,
    portForwards: FORWARDS,
    internalSources: [VPN_CIDR],
    vpnCidr: VPN_CIDR,
    vpnSubnetsByVm: {},
    vpcMembersByNetwork: {},
    cutoverActive: true,
    ...overrides
  })
}

/** Los elementos de cada `set` del ruleset, por nombre. */
function parseSets (texto) {
  const sets = {}
  const re = /set (\w+) \{([\s\S]*?)\n {4}\}/g
  let m
  while ((m = re.exec(texto))) {
    const elementos = /elements = \{ (.*?) \}/.exec(m[2])
    sets[m[1]] = elementos ? elementos[1].split(',').map(s => s.trim()) : []
  }
  return sets
}

const IP = Object.fromEntries(VMS.map(v => [v.id, v.private_ip]))

test('sin red interna, dos maquinas del MISMO dueño no se ven', () => {
  const texto = generar()

  // Ni un solo set de origenes: nadie confia en nadie.
  assert.doesNotMatch(texto, /origenes_vm/)

  // Y cada una conserva su default-deny, que es lo que se lleva el paquete.
  for (const id of [1, 2, 3]) {
    assert.match(texto, new RegExp(`ip daddr ${IP[id].replace(/\./g, '\\.')} ct state new counter drop comment "vm:${id} default-deny"`))
  }
})

test('con una red interna compartida se ven, y en los dos sentidos', () => {
  const sets = parseSets(generar({ vpcMembersByNetwork: { 1: [1, 2] } }))

  assert.deepEqual(sets.origenes_vm1, [IP[2]])
  assert.deepEqual(sets.origenes_vm2, [IP[1]])
  // Una maquina nunca lleva su propia /32: seria una regla que no puede
  // matchear, porque el trafico de una VM contra si misma no pasa por el host.
  assert.ok(!sets.origenes_vm1.includes(IP[1]))
  // Y la tercera del MISMO dueño, que no esta en la red, sigue afuera.
  assert.equal(sets.origenes_vm3, undefined)
  assert.ok(!sets.origenes_vm1.includes(IP[3]))
})

test('la regla de accept se emite para las dos, sin lista de puertos', () => {
  const texto = generar({ vpcMembersByNetwork: { 1: [1, 2] } })
  assert.match(texto, /ip saddr @origenes_vm1 ip daddr 172\.20\.0\.5 ct state new counter accept comment "vm:1 interno"/)
  assert.match(texto, /ip saddr @origenes_vm2 ip daddr 172\.20\.0\.6 ct state new counter accept comment "vm:2 interno"/)
})

test('una maquina en DOS redes internas junta las dos, sin duplicados', () => {
  const sets = parseSets(generar({ vpcMembersByNetwork: { 1: [1, 2], 2: [1, 3] } }))
  assert.deepEqual([...sets.origenes_vm1].sort(), [IP[2], IP[3]].sort())
  // Y las que no comparten red entre si siguen sin verse: la 2 y la 3 solo
  // coinciden en tener a la 1 de vecina.
  assert.deepEqual(sets.origenes_vm2, [IP[1]])
  assert.deepEqual(sets.origenes_vm3, [IP[1]])
})

test('la misma maquina en dos redes no duplica su /32 en el set del vecino', () => {
  // Dos redes con exactamente los mismos miembros: el `Set` interno tiene que
  // colapsarlas. Un duplicado no rompe nft, pero `flags interval` rechaza
  // elementos solapados y dos veces la misma /32 ES un solapamiento exacto.
  const sets = parseSets(generar({ vpcMembersByNetwork: { 1: [1, 2], 2: [1, 2] } }))
  assert.deepEqual(sets.origenes_vm1, [IP[2]])
})

test('DOS DUEÑOS EN LA MISMA RED: el generador lo ignora igual', () => {
  // Este caso NO se puede crear por la API -- `setVmsDeLaRed` valida que todas
  // las maquinas sean del dueño de la red-- y por eso mismo es el unico que hay
  // que probar aca: es la defensa en profundidad, la ultima linea donde una fila
  // corrupta (un INSERT a mano, una membresia que sobrevivio a una
  // transferencia) todavia se puede impedir que abra la VM de un cliente a la de
  // otro. Si esta comprobacion se borrara, ningun otro test se pondria rojo.
  const sets = parseSets(generar({ vpcMembersByNetwork: { 9: [1, 4] } }))
  assert.equal(sets.origenes_vm1, undefined)
  assert.equal(sets.origenes_vm4, undefined)
})

test('ningun set lleva la subred entera del bridge', () => {
  // `172.20.0.0/24` es UNA subred compartida por todos los clientes del panel:
  // meterla en un set seria confiar en las maquinas de desconocidos.
  const sets = parseSets(generar({ vpcMembersByNetwork: { 1: [1, 2, 3] } }))
  for (const [nombre, elementos] of Object.entries(sets)) {
    if (nombre === 'internos') continue
    assert.ok(!elementos.includes('172.20.0.0/24'), `${nombre} contiene la subred entera`)
  }
})

test('una maquina legacy no puede ser miembro util', () => {
  // La 5 tiene IP publica adentro del huesped y no tiene `private_ip`. Meterla
  // en una red interna no le da nada a la 1, y sobre todo NO le mete una
  // direccion publica al set: `@internos` no la contiene, asi que `premark`
  // marcaria la respuesta y se iria por el tunel, fuera del host.
  const texto = generar({ vpcMembersByNetwork: { 1: [1, 5] } })
  const sets = parseSets(texto)
  assert.equal(sets.origenes_vm1, undefined)
  assert.equal(sets.origenes_vm5, undefined)
  assert.doesNotMatch(texto, /origenes_vm1 \{[\s\S]*?38\.180\.185\.99/)
})

test('la red interna no le gana al corte de egress', () => {
  // Con la salida deshabilitada, "solo entrante" no admite excepciones: la VM no
  // inicia nada, ni siquiera contra las vecinas con las que comparte red. El
  // drop tiene que ir ANTES del accept interno, o no se aplicaria nunca.
  const vms = VMS.map(v => (v.id === 1 ? { ...v, internet_egress: 0 } : v))
  const texto = generar({ vms, vpcMembersByNetwork: { 1: [1, 2] } })
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(texto)[1].split('\n')
  const iDrop = chain.findIndex(l => /vm:1 egress-disabled/.test(l))
  const iAccept = chain.findIndex(l => /origenes_vm1/.test(l))
  assert.ok(iDrop >= 0, 'falta el drop de egress')
  assert.ok(iAccept >= 0, 'falta el accept interno')
  assert.ok(iDrop < iAccept, 'el corte de egress tiene que ir antes del accept interno')
})

test('la VPN y la red interna se suman en el mismo set', () => {
  // Son dos permisos independientes sobre la misma maquina: un integrante de la
  // VPN entra desde afuera, una vecina de red interna es otra maquina del panel.
  const sets = parseSets(generar({
    vpcMembersByNetwork: { 1: [1, 2] },
    vpnSubnetsByVm: { 1: ['10.9.0.0/28'] }
  }))
  assert.deepEqual([...sets.origenes_vm1].sort(), [IP[2], '10.9.0.0/28'].sort())
  // La 2 solo tiene la vecina: la autorizacion de la VPN es por MAQUINA, no por
  // red interna, y no se contagia a las companeras.
  assert.deepEqual(sets.origenes_vm2, [IP[1]])
})

test('la propiedad general: todo accept interno tiene detras una red compartida', () => {
  // El barrido que sobrevive a un refactor: para CADA regla de accept por set,
  // cada elemento del set tiene que ser la privada de una maquina del mismo
  // dueño que comparta una red con la destinataria.
  const membresias = { 1: [1, 2], 2: [2, 3] }
  const texto = generar({ vpcMembersByNetwork: membresias })
  const sets = parseSets(texto)

  const comparteCon = (a, b) => Object.values(membresias).some(m => m.includes(a) && m.includes(b))
  const vmDeIp = (ip) => VMS.find(v => v.private_ip === ip)

  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(texto)[1]
  const re = /ip saddr @origenes_vm(\d+) ip daddr ([\d.]+) ct state new counter accept/g
  let m
  let vistas = 0
  while ((m = re.exec(chain))) {
    vistas++
    const destino = Number(m[1])
    for (const elemento of sets[`origenes_vm${destino}`]) {
      const origen = vmDeIp(elemento)
      assert.ok(origen, `${elemento} no es la privada de ninguna VM del escenario`)
      assert.equal(origen.owner_user_id, VMS.find(v => v.id === destino).owner_user_id,
        `la VM ${origen.id} y la ${destino} no son del mismo dueño`)
      assert.ok(comparteCon(origen.id, destino),
        `la VM ${origen.id} alcanza a la ${destino} sin compartir red interna`)
    }
  }
  assert.ok(vistas > 0, 'el escenario no genero ninguna regla que revisar')
})
