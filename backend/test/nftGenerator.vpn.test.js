'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const { buildRulesetText } = require('../src/services/nftGenerator')

/**
 * El aislamiento de la VPN NO lo hace WireGuard: el kernel impide que un peer
 * USE la direccion de otro (cryptokey routing), pero no que la ALCANCE. Quien lo
 * impide es este ruleset. Por eso la propiedad que se prueba aca no es "el texto
 * contiene tal linea" sino la de verdad: **ninguna regla deja que la subred de
 * una red VPN llegue a una VM que esa red no tiene autorizada** -- ni de otro
 * usuario, ni del suyo propio.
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
  { vm_id: 3, protocol: 'tcp', private_port: 443, public_port: 443 },
  { vm_id: 5, protocol: 'tcp', private_port: 80, public_port: 80 }
]

/**
 * Las redes del escenario. Lo importante esta en la primera: el usuario 1 tiene
 * DOS VMs (la 1 y la 3) y su unica red autoriza solo la 1. Ese caso no se podia
 * ni expresar con el modelo anterior, donde el set era por dueno y las dos VMs
 * compartian el mismo.
 */
const REDES = [
  { subnet: '10.9.0.0/28', owner: 1, vms: [1] },
  { subnet: '10.9.0.16/28', owner: 2, vms: [2, 4] },
  // Una red sin maquinas elegidas: no tiene que aparecer en ningun set.
  { subnet: '10.9.0.32/28', owner: 2, vms: [] }
]
const VPN_CIDR = '10.9.0.0/16'

/** `vm_id` -> subredes de las redes que la autorizan, como lo arma `loadState`. */
const SUBREDES_POR_VM = REDES.reduce((acc, red) => {
  for (const vmId of red.vms) (acc[vmId] ||= []).push(red.subnet)
  return acc
}, {})

function generar (overrides = {}) {
  return buildRulesetText({
    tableName: 'vpscp',
    bridges: BRIDGES,
    vms: VMS,
    portForwards: FORWARDS,
    internalSources: [VPN_CIDR],
    vpnCidr: VPN_CIDR,
    vpnSubnetsByVm: SUBREDES_POR_VM,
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

/** Las lineas de la cadena forward que dejan pasar algo. */
function acceptsDeForward (texto) {
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(texto)[1]
  return chain.split('\n').map(l => l.trim()).filter(l => /\baccept\b/.test(l))
}

test('cada VM se filtra con SU propio set de origenes', () => {
  const texto = generar()

  // Hacia adentro NO hay lista de puertos: quien esta en el set llega entero.
  assert.match(texto, /ip saddr @origenes_vm1 ip daddr 172\.20\.0\.5 ct state new counter accept comment "vm:1 interno"/)
  assert.match(texto, /ip saddr @origenes_vm2 ip daddr 172\.20\.0\.6 ct state new counter accept comment "vm:2 interno"/)
  // La VM 5 no la autoriza ninguna red y su dueño no tiene otras maquinas: sin
  // origenes de confianza no se emite ni el set ni la regla de accept.
  assert.doesNotMatch(texto, /origenes_vm5/)
  assert.match(texto, /ip daddr 172\.20\.0\.7 ct state new counter drop comment "vm:5 default-deny"/)
})

test('la lista de puertos solo gobierna la exposicion a internet', () => {
  // La VM 1 tiene un forward del 22 pero NO tiene IP publica: no se publica nada.
  const texto = generar()
  assert.doesNotMatch(texto, /ip daddr 172\.20\.0\.5 .*proto-dst/)

  // Con IP publica si: DNAT hacia la privada, SNAT 1:1 de salida y el accept
  // matcheado por el puerto ORIGINAL.
  const vms = VMS.map(v => (v.id === 1 ? { ...v, ip_address: '38.180.186.12' } : v))
  const conPublica = generar({ vms })
  assert.match(conPublica, /ip daddr 38\.180\.186\.12 tcp dport 22 dnat to 172\.20\.0\.5:22 comment "vm:1 publicado"/)
  assert.match(conPublica, /ip saddr 172\.20\.0\.5 oifname "wg0" snat to 38\.180\.186\.12 comment "vm:1 salida 1:1"/)
  assert.match(conPublica, /ip daddr 172\.20\.0\.5 meta l4proto tcp ct original proto-dst \{ 22 \}/)
})

test('el SNAT por VM va antes del SNAT del bridge', () => {
  // `snat` es terminal: gana el primero que matchea. Al reves, una VM con IP
  // publica saldria con la compartida y el SPF/rDNS de un servidor de correo
  // dejaria de cerrar -- el mensaje no rebota, se va a spam.
  const vms = VMS.map(v => (v.id === 1 ? { ...v, ip_address: '38.180.186.12' } : v))
  const post = /chain postrouting \{([\s\S]*?)\n {4}\}/.exec(generar({ vms }))[1].split('\n')
  const iVm = post.findIndex(l => /salida 1:1/.test(l))
  const iBridge = post.findIndex(l => /bridge:vmlan/.test(l))
  assert.ok(iVm >= 0 && iBridge >= 0 && iVm < iBridge)
})

test('una VM no alcanza la de otro cliente de la misma subred', () => {
  // El set lleva las /32 de las maquinas del dueño, nunca 172.20.0.0/24, que es
  // una sola subred compartida por todos los clientes del panel.
  const sets = parseSets(generar())
  for (const [nombre, elementos] of Object.entries(sets)) {
    if (nombre === 'internos') continue
    assert.ok(
      !elementos.includes('172.20.0.0/24'),
      `@${nombre} confia en la subred entera: eso habilita las VMs de otros clientes`
    )
  }
})

test('LA PROPIEDAD: una red solo alcanza las VMs que tiene autorizadas', () => {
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

    for (const red of REDES) {
      if (!(sets[origen[1]] || []).includes(red.subnet)) continue
      assert.ok(
        red.vms.includes(vm.id),
        `FUGA: la red ${red.subnet} (usuario ${red.owner}) alcanza la VM ${vm.id}, que NO tiene ` +
        `autorizada (autoriza: ${red.vms.join(', ') || 'ninguna'}). Regla: ${linea}`
      )
    }
  }
})

test('una VM del propio dueno que la red NO autoriza queda afuera', () => {
  // El caso que el modelo por dueno no podia expresar: el usuario 1 tiene las
  // VMs 1 y 3, y su unica red autoriza solo la 1.
  const texto = generar()
  const sets = parseSets(texto)

  assert.ok(sets.origenes_vm1.includes('10.9.0.0/28'), 'la VM autorizada tiene la subred')
  assert.equal(sets.origenes_vm3, undefined, 'la VM NO autorizada no tiene set propio')
  assert.doesNotMatch(texto, /ip daddr 38\.180\.185\.99 ct state new counter accept comment "vm:3 vpn/)
})

test('una red sin maquinas elegidas no aparece en ningun set de origenes', () => {
  const sets = parseSets(generar())
  for (const [nombre, elementos] of Object.entries(sets)) {
    if (nombre === 'internos') continue // ahi va el CIDR entero, a proposito
    assert.ok(!elementos.includes('10.9.0.32/28'), `la red vacia se filtro en @${nombre}`)
  }
})

test('los integrantes de la VPN no se ven entre si', () => {
  assert.match(generar(), /ip saddr 10\.9\.0\.0\/16 ip daddr 10\.9\.0\.0\/16 counter drop comment "vpn: integrantes aislados"/)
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
  assert.ok(parseSets(generar()).internos.includes(VPN_CIDR))
})

test('una VM dedicada autorizada recibe su accept, antes del default-deny', () => {
  const texto = generar()
  assert.match(texto, /ip saddr @origenes_vm4 ip daddr 38\.180\.185\.95 ct state new counter accept comment "vm:4 vpn \(interno\)"/)

  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(texto)[1].split('\n')
  const iAccept = chain.findIndex(l => /vm:4 vpn \(interno\)/.test(l))
  const iDeny = chain.findIndex(l => /vm:4 default-deny/.test(l))
  assert.ok(iAccept >= 0 && iDeny >= 0 && iAccept < iDeny)
})

test('sin VPN el ruleset es el de antes', () => {
  const texto = generar({ internalSources: [], vpnCidr: null, vpnSubnetsByVm: {} })
  assert.doesNotMatch(texto, /vpn:/)
  // Sin VPN, los unicos origenes de confianza que quedan son las maquinas
  // hermanas; en este escenario cada dueño tiene una sola VM NAT, asi que no se
  // emite ningun set.
  assert.doesNotMatch(texto, /origenes_vm\d/)
  assert.match(texto, /ip daddr 172\.20\.0\.5 ct state new counter drop comment "vm:1 default-deny"/)
})

test('una VM con el egress deshabilitado queda aislada tambien de la VPN', () => {
  const vms = VMS.map(v => (v.id === 4 ? { ...v, internet_egress: 0 } : v))
  const chain = /chain forward \{([\s\S]*?)\n {4}\}/.exec(generar({ vms }))[1].split('\n')

  const iCorte = chain.findIndex(l => /vm:4 egress-disabled \(entrante\)/.test(l))
  const iVpn = chain.findIndex(l => /vm:4 vpn \(interno\)/.test(l))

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

test('REGRESION: la subred de una red borrada no sobrevive en el set de la VM', {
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

  const aplicar = (subredesPorVm) => {
    fs.writeFileSync(tmp, buildRulesetText({
      tableName: tabla,
      bridges: BRIDGES,
      vms: VMS,
      portForwards: FORWARDS,
      internalSources: [VPN_CIDR],
      vpnCidr: VPN_CIDR,
      vpnSubnetsByVm: subredesPorVm,
      cutoverActive: true
    }))
    execFileSync('nft', ['-f', tmp], { stdio: 'pipe' })
  }

  try {
    aplicar({ 1: ['10.9.0.0/28'] })
    // La red se borra y el usuario crea otra, que recibe un bloque distinto.
    aplicar({ 1: ['10.9.5.0/28'] })

    const vigente = execFileSync('nft', ['list', 'table', 'inet', tabla], { encoding: 'utf8' })
    const elementos = /set origenes_vm1 \{[\s\S]*?elements = \{([\s\S]*?)\}/.exec(vigente)[1]

    assert.ok(elementos.includes('10.9.5.0/28'), 'la subred nueva tiene que estar')
    assert.ok(
      !elementos.includes('10.9.0.0/28'),
      `la subred de la red BORRADA sobrevivio en el kernel: ${elementos.trim()}`
    )

    // Y un set que deja de emitirse no queda dando vueltas.
    aplicar({})
    const sinVpn = execFileSync('nft', ['list', 'table', 'inet', tabla], { encoding: 'utf8' })
    assert.doesNotMatch(sinVpn, /origenes_vm1/, 'el set de la VM sin autorizaciones sobrevivio')
  } finally {
    execFileSync('nft', ['delete', 'table', 'inet', tabla], { stdio: 'ignore' })
    fs.rmSync(tmp, { force: true })
  }
})
