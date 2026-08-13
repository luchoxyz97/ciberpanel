'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const networkSettings = require('../src/services/networkSettings')
const nftGenerator = require('../src/services/nftGenerator')
const config = require('../src/config')
const { MESSAGES } = require('../src/i18n/messages')

/**
 * El modo de operacion: proveedor (pool de IPv4 publicas por el tunel) o
 * laboratorio (NAT puro sobre una red privada, sin ninguna direccion publica).
 *
 * Lo que estos tests cuidan NO es que el laboratorio funcione -- eso se ve en el
 * host-- sino las dos cosas que un cambio futuro puede romper sin que nada
 * avise:
 *
 *   1. Que el modo PROVEEDOR siga generando exactamente lo mismo que antes. Es
 *      el que esta en produccion con clientes reales, y el codigo que lo genera
 *      ahora pasa por ramas nuevas.
 *   2. Que en laboratorio no se emita NI UNA regla que hable de una direccion
 *      publica. Ese es el error que no se ve: nftables acepta un `snat to` hacia
 *      una IP que el host no tiene, y las conexiones se van sin volver.
 */

// --- Los datos minimos que necesita el generador -----------------------------

const BRIDGE_NAT = {
  id: 1, name: 'vmlan', mode: 'nat_shared', enabled: 1,
  subnet_cidr: '172.20.0.0/24', gateway_ip: '172.20.0.1', nat_gateway_ip: '38.244.199.186'
}
// El mismo bridge tal como queda configurado en una casa: sin `nat_gateway_ip`,
// porque no hay ninguna direccion publica que poner ahi.
const BRIDGE_NAT_CASA = { ...BRIDGE_NAT, nat_gateway_ip: null, subnet_cidr: '192.168.100.0/24', gateway_ip: '192.168.100.1' }

const VM_CON_PUBLICA = {
  id: 7, name: 'web', owner_user_id: 3, internet_egress: 1,
  private_ip: '172.20.0.10', ip_address: '38.180.185.90',
  bridge_name: 'vmlan', bridge_mode: 'nat_shared'
}
const VM_SIN_PUBLICA = {
  id: 8, name: 'db', owner_user_id: 3, internet_egress: 1,
  private_ip: '172.20.0.11', ip_address: null,
  bridge_name: 'vmlan', bridge_mode: 'nat_shared'
}

const FORWARDS = [
  { vm_id: 7, public_port: 31022, private_port: 22, protocol: 'tcp', enabled: 1 },
  { vm_id: 8, public_port: 31080, private_port: 80, protocol: 'tcp', enabled: 1 }
]

/**
 * `vpcMembersByNetwork` es explicito y por defecto vacio.
 *
 * Desde que existen las redes internas, dos VMs del mismo dueño NO se ven entre
 * si: hace falta una red que lo diga. Los tests que necesitan un `origenes_vm<N>`
 * poblado tienen que pedirlo, y eso es una mejora -- antes el set aparecia solo,
 * por un default del generador, y era facil creer que lo probado era otra cosa.
 */
function ruleset (perfil, { bridges, vms, vpcMembersByNetwork } = {}) {
  return nftGenerator.buildRulesetText({
    tableName: 'vpscp',
    bridges: bridges || [BRIDGE_NAT],
    vms: vms || [VM_CON_PUBLICA, VM_SIN_PUBLICA],
    portForwards: FORWARDS,
    internalSources: [config.network.vpn.cidr],
    vpnCidr: config.network.vpn.cidr,
    vpnSubnetsByVm: {},
    vpcMembersByNetwork: vpcMembersByNetwork || {},
    cutoverActive: false,
    perfil
  })
}

const PROVEEDOR = networkSettings.perfilDesde({ operation_mode: 'provider', dedicated_ip_enabled: 1 })
const LABORATORIO = networkSettings.perfilDesde({
  operation_mode: 'homelab',
  uplink_interface: 'eno1',
  publish_address: '192.168.1.50',
  trusted_cidrs: '192.168.1.0/24'
})

// --- El perfil ----------------------------------------------------------------

test('sin fila, o con la fila de una instalacion vieja, el perfil es el de PROVEEDOR', () => {
  // La migracion deja `operation_mode` en 'provider' y todo lo demas en NULL. Si
  // eso resolviera a otra cosa, un despliegue le cambiaria la topologia a un
  // panel con clientes sin que nadie lo decida.
  for (const fila of [null, undefined, {}, { operation_mode: 'provider' }]) {
    const p = networkSettings.perfilDesde(fila)
    assert.equal(p.laboratorio, false)
    assert.equal(p.uplinkInterface, 'wg0', 'la interfaz de salida tiene que seguir siendo la del tunel')
    assert.equal(p.publishAddress, null)
    assert.deepEqual(p.trustedCidrs, [])
    assert.equal(p.publicPortMax, config.network.publicPortMax)
    assert.deepEqual(p.reservedHostPorts, [])
    assert.equal(p.usaRuteoPorMarca, true)
    assert.equal(p.usaMasquerade, false)
  }
})

test('en proveedor el endpoint y el MTU de la VPN siguen saliendo del .env', () => {
  const p = networkSettings.perfilDesde({ operation_mode: 'provider' })
  assert.equal(p.vpnEndpointHost, config.network.vpn.endpointHost)
  assert.equal(p.vpnMtu, config.network.vpn.mtu)
})

test('en laboratorio el MTU de la VPN sube a 1420, porque ya no hay un tunel debajo', () => {
  // 1340 = 1400 (MTU de wg0) - 60. Sin wg0 ese descuento no corresponde, y
  // dejarlo puesto no rompe de frente: recorta el MTU de mas y se paga en
  // rendimiento, que es de las cosas que nadie relaciona con este archivo.
  assert.equal(LABORATORIO.vpnMtu, 1420)
  // Pero un valor cargado a mano gana siempre: puede haber un tunel del ISP,
  // PPPoE, o cualquier otra cosa que coma bytes.
  assert.equal(networkSettings.perfilDesde({ operation_mode: 'homelab', vpn_mtu: 1280 }).vpnMtu, 1280)
})

test('en laboratorio el techo de puerto son los 65535 completos', () => {
  // Los 35565 son un limite de LA RED del proveedor -- por encima de eso nada
  // llega a ese host--, no una politica del panel. En una casa no existe.
  assert.equal(LABORATORIO.publicPortMax, 65535)
  assert.equal(networkSettings.perfilDesde({ operation_mode: 'homelab', public_port_max: 40000 }).publicPortMax, 40000)
})

test('los puertos del propio panel estan reservados en laboratorio, y NO en proveedor', () => {
  // En laboratorio todas las VMs publican sobre la MISMA direccion, asi que un
  // forward al puerto del backend se lo saca al panel y deja a quien lo hizo sin
  // forma de entrar a deshacerlo. En proveedor cada VM tiene su propia /32 y no
  // hay nada que robar.
  assert.deepEqual(PROVEEDOR.reservedHostPorts, [])
  for (const p of [22, 80, 443, Number(config.server.port), Number(config.network.vpn.listenPort)]) {
    assert.ok(LABORATORIO.reservedHostPorts.includes(p), `falta reservar el ${p}`)
  }
})

test('los puertos reservados a mano se suman a los del panel, sin duplicar', () => {
  const p = networkSettings.perfilDesde({ operation_mode: 'homelab', reserved_host_ports: '8096, 32400, 22' })
  assert.ok(p.reservedHostPorts.includes(8096))
  assert.ok(p.reservedHostPorts.includes(32400))
  assert.equal(p.reservedHostPorts.filter((x) => x === 22).length, 1)
  // Ordenados: la lista se muestra en la pantalla del modo de operacion.
  assert.deepEqual([...p.reservedHostPorts].sort((a, b) => a - b), p.reservedHostPorts)
})

test('las redes de confianza NO se aplican en modo proveedor, aunque la columna tenga texto', () => {
  // Es la diferencia entre un atajo comodo y un agujero: en una casa "confio en
  // 192.168.1.0/24" es mi propia red; en un proveedor esa subred es la de un
  // cliente cualquiera, y meterla en el set de origenes abriria TODAS las VMs de
  // TODOS los clientes entre si. Que la columna quede escrita al volver de
  // laboratorio a proveedor es normal -- alternar no borra la configuracion.
  const p = networkSettings.perfilDesde({ operation_mode: 'provider', trusted_cidrs: '192.168.1.0/24' })
  assert.deepEqual(p.trustedCidrs, [])
  // Y lo mismo con la direccion de publicacion, por el mismo motivo: publicar
  // sobre ella en proveedor mandaria los puertos de todas las VMs a una sola
  // direccion que no le corresponde a ninguna.
  assert.equal(networkSettings.perfilDesde({ operation_mode: 'provider', publish_address: '192.168.1.50' }).publishAddress, null)
})

test('el modo laboratorio le gana al interruptor de la oferta de IP publica', () => {
  const p = networkSettings.perfilDesde({ operation_mode: 'homelab', dedicated_ip_enabled: 1 })
  assert.equal(p.ofrecePublicas, false)
})

// --- Los dos rechazos, que tienen que decir cosas distintas -------------------

function trxConAjustes (fila) {
  const chain = { where: () => chain, first: async () => fila }
  const trx = () => chain
  trx.fn = { now: () => 'NOW()' }
  return trx
}

test('en laboratorio el rechazo de la IP publica NO es el de "oferta apagada"', async () => {
  // Son dos situaciones que mandan a cosas distintas: con la oferta apagada la
  // direccion puede volver, y en un panel sobre red privada no hay ninguna que
  // esperar. Decir "por el momento" ahi seria prometer algo que no va a pasar.
  await assert.rejects(
    () => networkSettings.assertPuedeOfrecerIpPublica(trxConAjustes({ id: 1, operation_mode: 'homelab', dedicated_ip_enabled: 1 })),
    (err) => {
      assert.equal(err.status, 400)
      assert.equal(err.messageKey, 'errors.vm.publicIpNotInHomelab')
      return true
    }
  )
})

test('los dos motivos estan traducidos y no dicen lo mismo', () => {
  for (const locale of ['es', 'en']) {
    for (const clave of ['errors.vm.publicIpNotInHomelab', 'errors.network.poolNotInHomelab']) {
      assert.equal(typeof MESSAGES[locale][clave], 'string', `falta ${clave} en ${locale}`)
      assert.ok(MESSAGES[locale][clave].length > 0)
    }
  }
  assert.notEqual(MESSAGES.es['errors.vm.publicIpNotInHomelab'], MESSAGES.es['errors.vm.publicIpOfferingDisabled'])
})

test('el pool no se administra en laboratorio, y si en proveedor', async () => {
  assert.equal(await networkSettings.assertPoolAdministrable(trxConAjustes({ id: 1, operation_mode: 'provider' })), true)
  await assert.rejects(
    () => networkSettings.assertPoolAdministrable(trxConAjustes({ id: 1, operation_mode: 'homelab' })),
    (err) => err.messageKey === 'errors.network.poolNotInHomelab'
  )
})

// --- El ruleset ---------------------------------------------------------------

test('PROVEEDOR: el ruleset es identico al que se generaba sin perfil', () => {
  // El seguro de que nada de esto le cambio el firewall al panel en produccion.
  // `perfil: undefined` es como lo llamaba el codigo anterior.
  assert.equal(ruleset(PROVEEDOR), ruleset(undefined))
})

test('PROVEEDOR: sigue saliendo por wg0, con SNAT fijo y marca de ruteo', () => {
  const texto = ruleset(PROVEEDOR)
  assert.match(texto, /ip saddr 172\.20\.0\.10 oifname "wg0" snat to 38\.180\.185\.90/)
  assert.match(texto, /ip saddr 172\.20\.0\.0\/24 oifname "wg0" snat to 38\.244\.199\.186/)
  assert.match(texto, /iifname "vmlan" ip daddr != @internos meta mark set 1/)
  assert.doesNotMatch(texto, /masquerade/)
})

test('LABORATORIO: masquerade por la NIC de la casa, y ni un solo snat a una publica', () => {
  const texto = ruleset(LABORATORIO, { bridges: [BRIDGE_NAT_CASA] })
  assert.match(texto, /ip saddr 192\.168\.100\.0\/24 oifname "eno1" masquerade/)
  // El que importa: la VM conserva su `ip_address` de cuando el panel era un
  // proveedor, y emitir su SNAT 1:1 pondria un origen que este host no tiene.
  assert.doesNotMatch(texto, /snat to/)
  assert.doesNotMatch(texto, /38\.180\.185\.90/)
  assert.doesNotMatch(texto, /38\.244\.199\.186/)
})

test('LABORATORIO: no se marca nada, porque no hay tabla de ruteo alternativa', () => {
  const texto = ruleset(LABORATORIO, { bridges: [BRIDGE_NAT_CASA] })
  assert.doesNotMatch(texto, /meta mark set 1/)
  // La cadena se declara igual: que aparezca y desaparezca haria que dos
  // instalaciones del mismo panel se vieran estructuralmente distintas.
  assert.match(texto, /chain premark \{/)
})

test('LABORATORIO: un bridge sin nat_gateway_ip igual emite su salida a internet', () => {
  // En proveedor ese campo es obligatorio para el SNAT. Exigirlo aca dejaria al
  // bridge sin ninguna regla de salida, o sea a todas las VMs sin internet, y el
  // sintoma no apunta a ningun lado.
  assert.match(ruleset(LABORATORIO, { bridges: [BRIDGE_NAT_CASA] }), /oifname "eno1" masquerade/)
})

test('LABORATORIO: TODA VM publica sobre la direccion del host, tenga o no ip_address', () => {
  const texto = ruleset(LABORATORIO, { bridges: [BRIDGE_NAT_CASA] })
  assert.match(texto, /ip daddr 192\.168\.1\.50 tcp dport 31022 dnat to 172\.20\.0\.10:22/)
  assert.match(texto, /ip daddr 192\.168\.1\.50 tcp dport 31080 dnat to 172\.20\.0\.11:80/)
})

test('LABORATORIO: el forward deja pasar los puertos de la VM SIN ip_address', () => {
  // El bug que esto cubre: el DNAT mandaba la conexion a la privada y la cadena
  // `forward` la descartaba con el default-deny, porque el accept de puertos
  // publicados estaba gateado en "tiene IP publica". Puertos publicados que no
  // responden nunca, sin un solo error en ningun lado.
  const texto = ruleset(LABORATORIO, { bridges: [BRIDGE_NAT_CASA] })
  assert.match(texto, /ip daddr 172\.20\.0\.11 meta l4proto tcp ct original proto-dst \{ 31080 \}[^\n]*accept/)
})

test('LABORATORIO: la red de confianza entra en los origenes de cada VM', () => {
  const texto = ruleset(LABORATORIO, { bridges: [BRIDGE_NAT_CASA] })
  assert.match(texto, /set origenes_vm7 \{[\s\S]*?192\.168\.1\.0\/24/)
  assert.match(texto, /set origenes_vm8 \{[\s\S]*?192\.168\.1\.0\/24/)
})

test('sin direccion de publicacion no se emite ningun DNAT, en vez de emitirlo mal', () => {
  const sinDireccion = networkSettings.perfilDesde({ operation_mode: 'homelab', uplink_interface: 'eno1' })
  const texto = ruleset(sinDireccion, { bridges: [BRIDGE_NAT_CASA] })
  assert.doesNotMatch(texto, /dnat to/)
  // Y la salida a internet sigue estando: la falta de una direccion de
  // publicacion no puede dejar a las VMs sin red.
  assert.match(texto, /masquerade/)
})

// --- El set que puede tumbar el ruleset entero -------------------------------

test('una red de confianza que contiene a las privadas no invalida el set', () => {
  // `flags interval` rechaza elementos solapados, y un set invalido no tumba una
  // regla: invalida el ruleset COMPLETO al validar, `nftApply` deja la tabla
  // vigente intacta y el panel cree que aplico. La ruta ya rechaza los
  // solapamientos que puede ver al guardar, pero una VM creada DESPUES cae
  // dentro de un CIDR ya guardado y ahi no hay ninguna pantalla mirando.
  const perfil = networkSettings.perfilDesde({
    operation_mode: 'homelab', uplink_interface: 'eno1', publish_address: '192.168.1.50',
    trusted_cidrs: '172.20.0.0/16'
  })
  // La red interna es OBLIGATORIA para que este test pruebe lo que dice. Sin
  // ella, la /32 de la maquina hermana ni siquiera llega a ser candidata al set
  // -- las dos VMs son del mismo dueño, pero eso ya no alcanza-- y el
  // `doesNotMatch` de abajo pasaria por el motivo equivocado: no porque
  // `sinSolapamientos` la haya filtrado, sino porque nunca estuvo. Un test verde
  // que dejo de cubrir su invariante es peor que uno rojo.
  const texto = ruleset(perfil, { bridges: [BRIDGE_NAT_CASA], vpcMembersByNetwork: { 1: [7, 8] } })
  const set = texto.match(/set origenes_vm7 \{[\s\S]*?\}/)[0]
  assert.match(set, /172\.20\.0\.0\/16/)
  // La /32 de la maquina hermana esta CONTENIDA en esa /16: tiene que haber
  // quedado afuera, o nft rechaza el ruleset.
  assert.doesNotMatch(set, /172\.20\.0\.11(?!\d)/)
})

test('el filtro de solapamientos no se come elementos que solo comparten prefijo de texto', () => {
  // `172.20.0.1` y `172.20.0.11` empiezan igual como cadenas y no se contienen
  // como rangos. Un filtro hecho con `startsWith` se comeria uno de los dos.
  const perfil = networkSettings.perfilDesde({
    operation_mode: 'homelab', uplink_interface: 'eno1', publish_address: '192.168.1.50'
  })
  const vms = [
    { ...VM_SIN_PUBLICA, id: 8, private_ip: '172.20.0.1' },
    { ...VM_SIN_PUBLICA, id: 9, private_ip: '172.20.0.11' },
    { ...VM_SIN_PUBLICA, id: 10, private_ip: '172.20.0.2' }
  ]
  // Las tres en la misma red interna: es lo que hace que la 10 tenga en su set
  // las /32 de las otras dos, que es lo unico que este test necesita mirar.
  const texto = ruleset(perfil, {
    bridges: [BRIDGE_NAT_CASA], vms, vpcMembersByNetwork: { 1: [8, 9, 10] }
  })
  const set = texto.match(/set origenes_vm10 \{[\s\S]*?\}/)[0]
  assert.match(set, /172\.20\.0\.1(,|\s|\})/)
  assert.match(set, /172\.20\.0\.11/)
})
