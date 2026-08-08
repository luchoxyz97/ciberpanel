'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const { buildRulesetText } = require('../src/services/nftGenerator')

/**
 * El aislamiento entre usuarios de la VPN NO lo hace WireGuard: el kernel
 * impide que un peer USE la direccion de otro (cryptokey routing), pero no que
 * la ALCANCE. Quien lo impide es este ruleset. Por eso la propiedad que se
 * prueba aca no es "el texto contiene tal linea" sino la de verdad: **ninguna
 * regla permite que la subred VPN de un usuario llegue a la VM de otro**.
 */

const BRIDGES = [
  { name: 'vmlan', mode: 'nat_shared', enabled: 1, subnet_cidr: '172.20.0.0/24', nat_gateway_ip: '38.244.199.186' },
  { name: 'wanip', mode: 'dedicated_ip', enabled: 1, subnet_cidr: null, nat_gateway_ip: null }
]

const VMS = [
  { id: 1, owner_user_id: 1, bridge_mode: 'nat_shared', private_ip: '172.20.0.5', internet_egress: 1 },
  { id: 2, owner_user_id: 2, bridge_mode: 'nat_shared', private_ip: '172.20.0.6', internet_egress: 1 },
  { id: 3, owner_user_id: 1, bridge_mode: 'dedicated_ip', ip_address: '38.180.185.99', internet_egress: 1 },
  { id: 4, owner_user_id: 2, bridge_mode: 'dedicated_ip', ip_address: '38.180.185.95', internet_egress: 1 },
  { id: 5, owner_user_id: 3, bridge_mode: 'nat_shared', private_ip: '172.20.0.7', internet_egress: 1 }
]

const FORWARDS = [
  { vm_id: 1, protocol: 'tcp', private_port: 22, public_port: 22 },
  { vm_id: 2, protocol: 'tcp', private_port: 3389, public_port: 3389 },
  { vm_id: 5, protocol: 'tcp', private_port: 80, public_port: 80 }
]

// Usuario 1 con una red, usuario 2 con dos, usuario 3 sin ninguna.
const SUBREDES_POR_DUENO = { 1: ['10.9.0.0/28'], 2: ['10.9.0.16/28', '10.9.0.32/28'] }
const VPN_CIDR = '10.9.0.0/16'

function generar (overrides = {}) {
  return buildRulesetText({
    tableName: 'vpscp',
    bridges: BRIDGES,
    vms: VMS,
    portForwards: FORWARDS,
    internalSources: [VPN_CIDR],
    vpnCidr: VPN_CIDR,
    vpnSubnetsByOwner: SUBREDES_POR_DUENO,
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

/** Las lineas `accept` de la cadena forward. */
function acceptsDeForward (texto) {
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(texto)[1]
  return chain.split('\n').map(l => l.trim()).filter(l => l.endsWith('accept') || / accept /.test(l))
}

test('cada VM se filtra con el set de origenes de SU dueno', () => {
  const texto = generar()

  // VM 1 (usuario 1) y VM 2 (usuario 2) tienen que usar sets distintos.
  assert.match(texto, /ip saddr @origenes_u1 ip daddr 172\.20\.0\.5 tcp dport \{ 22 \}/)
  assert.match(texto, /ip saddr @origenes_u2 ip daddr 172\.20\.0\.6 tcp dport \{ 3389 \}/)
  // El usuario 3 no tiene VPN: cae en el set base.
  assert.match(texto, /ip saddr @origenes_base ip daddr 172\.20\.0\.7 tcp dport \{ 80 \}/)
  assert.doesNotMatch(texto, /origenes_u3/)
})

test('LA PROPIEDAD: ninguna subred VPN puede alcanzar la VM de otro dueno', () => {
  const texto = generar()
  const sets = parseSets(texto)

  const vmsPorIp = new Map()
  for (const vm of VMS) vmsPorIp.set(vm.private_ip || vm.ip_address, vm)

  for (const linea of acceptsDeForward(texto)) {
    const origen = /ip saddr @(\w+)/.exec(linea)
    const destino = /ip daddr (\d+\.\d+\.\d+\.\d+)/.exec(linea)
    if (!origen || !destino) continue

    const vm = vmsPorIp.get(destino[1])
    assert.ok(vm, `regla hacia una IP que no es de ninguna VM: ${linea}`)

    // De todos los elementos del set de origen, los que son subredes VPN.
    const subredesVpn = (sets[origen[1]] || []).filter(e => e.startsWith('10.9.'))

    for (const [ownerId, subredes] of Object.entries(SUBREDES_POR_DUENO)) {
      for (const subred of subredes) {
        if (!subredesVpn.includes(subred)) continue
        assert.equal(
          String(vm.owner_user_id), String(ownerId),
          `FUGA: la subred ${subred} del usuario ${ownerId} alcanza la VM ${vm.id}, ` +
          `que es del usuario ${vm.owner_user_id}. Regla: ${linea}`
        )
      }
    }
  }
})

test('los integrantes de la VPN no se ven entre si', () => {
  const texto = generar()
  assert.match(texto, new RegExp(`ip saddr ${VPN_CIDR.replace(/[.\\/]/g, '\\$&')} ip daddr ${VPN_CIDR.replace(/[.\\/]/g, '\\$&')} counter drop`))
})

test('la VPN no da salida a internet', () => {
  const texto = generar()
  assert.match(texto, /ip saddr 10\.9\.0\.0\/16 ip daddr != @internos counter drop comment "vpn: sin salida a internet"/)
  // Y no se emite ningun SNAT para el pool de la VPN.
  const postrouting = /chain postrouting \{([\s\S]*?)\n {4}\}/.exec(texto)[1]
  assert.doesNotMatch(postrouting, /10\.9\./)
})

test('los cortes de la VPN van ANTES del accept de established', () => {
  // Si fueran despues, un flujo ya abierto los esquivaria y la garantia valdria
  // "salvo lo que ya estaba andando", que no es una garantia.
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(generar())[1].split('\n')
  const iAislados = chain.findIndex(l => /integrantes aislados/.test(l))
  const iSinSalida = chain.findIndex(l => /sin salida a internet/.test(l))
  const iEstablished = chain.findIndex(l => /ct state established,related accept/.test(l))

  assert.ok(iAislados > 0 && iSinSalida > 0 && iEstablished > 0)
  assert.ok(iAislados < iEstablished, 'el aislamiento entre integrantes va antes de established')
  assert.ok(iSinSalida < iEstablished, 'el corte de salida va antes de established')
})

test('el CIDR de la VPN entra como destino interno', () => {
  // Sin esto, `premark` marca la respuesta de una VM a un peer y la manda por
  // `default dev wg0`: sale del host y se pierde.
  const sets = parseSets(generar())
  assert.ok(sets.internos.includes(VPN_CIDR), 'el pool de la VPN tiene que estar en @internos')
})

test('un dueno con VPN alcanza sus VMs con IP dedicada', () => {
  const texto = generar()
  assert.match(texto, /ip saddr @origenes_u1 ip daddr 38\.180\.185\.99 ct state new counter accept comment "vm:3 vpn \(interno\)"/)
  assert.match(texto, /ip saddr @origenes_u2 ip daddr 38\.180\.185\.95 ct state new counter accept comment "vm:4 vpn \(interno\)"/)
})

test('el accept de VPN va antes del default-deny de esa misma VM', () => {
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(generar())[1].split('\n')
  const iAccept = chain.findIndex(l => /vm:3 vpn \(interno\)/.test(l))
  const iDeny = chain.findIndex(l => /vm:3 default-deny/.test(l))
  assert.ok(iAccept >= 0 && iDeny >= 0 && iAccept < iDeny)
})

test('sin VPN el ruleset no cambia respecto de lo que habia', () => {
  const texto = buildRulesetText({
    tableName: 'vpscp',
    bridges: BRIDGES,
    vms: VMS,
    portForwards: FORWARDS,
    internalSources: [],
    vpnCidr: null,
    vpnSubnetsByOwner: {},
    cutoverActive: true
  })
  assert.doesNotMatch(texto, /vpn:/)
  assert.doesNotMatch(texto, /origenes_u\d/)
  // Todas las VMs NAT caen en el set base.
  assert.match(texto, /ip saddr @origenes_base ip daddr 172\.20\.0\.5/)
})

test('una VM con el egress deshabilitado queda aislada tambien de la VPN', () => {
  const vms = VMS.map(v => (v.id === 3 ? { ...v, internet_egress: 0 } : v))
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(generar({ vms }))[1].split('\n')

  const iCorte = chain.findIndex(l => /vm:3 egress-disabled \(entrante\)/.test(l))
  const iVpn = chain.findIndex(l => /vm:3 vpn \(interno\)/.test(l))

  assert.ok(iCorte >= 0, 'sigue emitiendose el corte total')
  // El corte va antes: "aislada" significa aislada, tambien del tunel.
  assert.ok(iCorte < iVpn, 'el corte total tiene que ganarle al accept de la VPN')
})

// --- Validacion real contra nft ---------------------------------------------

function tieneNft () {
  try {
    execFileSync('nft', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

test('el ruleset generado es sintacticamente valido para nft', { skip: !tieneNft() && 'nft no esta disponible' }, () => {
  // `nft -c` solo comprueba, no aplica: es exactamente lo que hace `nftApply`
  // antes de escribir de verdad. Un ruleset invalido no tumba una regla, tumba
  // el ruleset ENTERO y deja al panel sin poder aplicar ningun cambio de red.
  const tmp = path.join(os.tmpdir(), `vpscp-test-${process.pid}.nft`)
  try {
    fs.writeFileSync(tmp, generar())
    execFileSync('nft', ['-c', '-f', tmp], { stdio: 'pipe' })
  } finally {
    fs.rmSync(tmp, { force: true })
  }
})

// --- Regresion: los sets no pueden sobrevivir a una regeneracion -------------

test('el ruleset se reconstruye con `delete table`, no con `flush table`', () => {
  const cabecera = generar().split('\n').slice(0, 3)
  assert.equal(cabecera[0], 'add table inet vpscp')
  assert.equal(cabecera[1], 'delete table inet vpscp', '`flush table` NO borra los sets: ver el comentario del generador')
  assert.equal(cabecera[2], 'table inet vpscp {')
})

test('REGRESION: la subred de una red borrada no sobrevive en el set del dueno', {
  skip: (!tieneNft() && 'nft no esta disponible') || (process.getuid() !== 0 && 'hace falta root')
}, () => {
  // Se prueba contra el KERNEL, no contra el texto, porque el bug no estaba en
  // lo que se generaba sino en lo que nftables hacia con ello: `flush table`
  // vacia las cadenas pero deja los sets con sus elementos, asi que un set que
  // se vuelve a emitir conserva los viejos y les suma los nuevos. La subred de
  // una red VPN borrada quedaba habilitada para siempre, y el allocator se la
  // entrega despues a OTRO usuario.
  //
  // Tabla propia y desechable: no se toca la del panel.
  const tabla = `vpscp_test_${process.pid}`
  const tmp = path.join(os.tmpdir(), `${tabla}.nft`)

  const aplicar = (subnetsPorDueno) => {
    fs.writeFileSync(tmp, buildRulesetText({
      tableName: tabla,
      bridges: BRIDGES,
      vms: VMS,
      portForwards: FORWARDS,
      internalSources: [VPN_CIDR],
      vpnCidr: VPN_CIDR,
      vpnSubnetsByOwner: subnetsPorDueno,
      cutoverActive: true
    }))
    execFileSync('nft', ['-f', tmp], { stdio: 'pipe' })
  }

  try {
    aplicar({ 1: ['10.9.0.0/28'] })
    // La red se borra y el usuario crea otra, que recibe un bloque distinto.
    aplicar({ 1: ['10.9.5.0/28'] })

    const vigente = execFileSync('nft', ['list', 'table', 'inet', tabla], { encoding: 'utf8' })
    const elementos = /set origenes_u1 \{[\s\S]*?elements = \{([\s\S]*?)\}/.exec(vigente)[1]

    assert.ok(elementos.includes('10.9.5.0/28'), 'la subred nueva tiene que estar')
    assert.ok(
      !elementos.includes('10.9.0.0/28'),
      `la subred de la red BORRADA sobrevivio en el kernel: ${elementos.trim()}`
    )

    // Y un set que deja de emitirse no queda dando vueltas.
    aplicar({})
    const sinVpn = execFileSync('nft', ['list', 'table', 'inet', tabla], { encoding: 'utf8' })
    assert.doesNotMatch(sinVpn, /origenes_u1/, 'el set del dueno sin redes sobrevivio')
  } finally {
    execFileSync('nft', ['delete', 'table', 'inet', tabla], { stdio: 'ignore' })
    fs.rmSync(tmp, { force: true })
  }
})
