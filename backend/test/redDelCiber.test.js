'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const nftGenerator = require('../src/services/nftGenerator')
const networkSettings = require('../src/services/networkSettings')

/**
 * La red del ciber tiene UNA politica: una PC sale a internet y no alcanza a
 * ninguna otra. Estos tests son la vigilancia de esa frase.
 *
 * El panel de hosting tenia aca dos topologias, un pool de direcciones y un set
 * por VM; el archivo que los cubria (`modoDeOperacion.test.js`) se fue con
 * ellos. Lo que queda es chico a proposito, y por eso mismo se puede afirmar
 * cosas fuertes: no que "hay una regla de drop", sino que **no hay ninguna
 * regla que abra nada**.
 */

const BRIDGE = { name: 'ciberlan', mode: 'nat_shared', enabled: 1, subnet_cidr: '172.21.0.0/24' }

function ruleset (extra = {}) {
  return nftGenerator.buildRulesetText({
    tableName: 'cibercp',
    bridges: [BRIDGE],
    perfil: { usaRuteoPorMarca: true },
    ...extra
  })
}

test('la tabla se borra y se redefine entera, nunca se vacia', () => {
  const t = ruleset()
  // `flush` dejaria vivas las cadenas que dejaron de generarse. Renombrar un
  // bridge dejaria la cadena vieja aplicandose a algo que ya no es lo que dice.
  assert.match(t, /^table inet cibercp\ndelete table inet cibercp\n/)
  assert.doesNotMatch(t, /flush/)
})

test('una PC sale a internet', () => {
  const t = ruleset()
  assert.match(t, /ip saddr 172\.21\.0\.0\/24 oifname != "ciberlan" counter masquerade/)
  assert.match(t, /iifname "ciberlan" counter accept/)
})

test('con direccion de salida declarada se emite snat y no masquerade', () => {
  // El caso del host que sale por un tunel: `masquerade` tomaria la punta del
  // /30 de wg0, que el proveedor no rutea de vuelta. Todo se ve sano y ninguna
  // maquina tiene internet.
  const t = ruleset({ bridges: [{ ...BRIDGE, nat_gateway_ip: '38.180.185.97' }] })
  assert.match(t, /ip saddr 172\.21\.0\.0\/24 oifname != "ciberlan" counter snat to 38\.180\.185\.97/)
  assert.doesNotMatch(t, /masquerade/)
})

test('una direccion de salida ilegible degrada a masquerade y no rompe el ruleset', () => {
  // `nft -f` rechaza el ARCHIVO ENTERO ante una sintaxis invalida, asi que un
  // valor sucio en la columna dejaria al host con el ruleset anterior --- y sin
  // ninguna pista de por que. Mejor la salida que ya habia.
  for (const sucia of ['', 'no-es-una-ip', '38.180.185.0/24', null, 12345]) {
    const t = ruleset({ bridges: [{ ...BRIDGE, nat_gateway_ip: sucia }] })
    assert.match(t, /counter masquerade/, `deberia degradar con ${JSON.stringify(sucia)}`)
    assert.doesNotMatch(t, /snat/)
  }
})

test('una PC no alcanza a otra, y el drop va ANTES del accept de salida', () => {
  const t = ruleset()
  const drop = t.indexOf('iifname "ciberlan" oifname "ciberlan" counter drop')
  const accept = t.indexOf('iifname "ciberlan" counter accept')
  assert.ok(drop > 0, 'falta el drop entre maquinas')
  assert.ok(accept > 0, 'falta la salida a internet')
  // Si el accept fuera primero se comeria el drop y las VMs se verian entre si
  // con el ruleset diciendo lo contrario. Es la falla que no se nota.
  assert.ok(drop < accept, 'el accept de salida se adelanto al drop entre maquinas')
})

test('nada entra sin invitacion: no se emite un solo DNAT', () => {
  const t = ruleset()
  assert.match(t, /oifname "ciberlan" ct state new counter drop/)
  // La afirmacion fuerte: no hay cadena de prerouting/dstnat NI la palabra dnat.
  // Sin puertos publicados, cualquier aparicion aca seria una via de entrada.
  assert.doesNotMatch(t, /dnat/i)
  assert.doesNotMatch(t, /hook prerouting priority dstnat/)
})

test('el ruleset NO crece con la cantidad de maquinas', () => {
  // La propiedad que hace barato el ciber: cuarenta sesiones concurrentes
  // generan lo mismo que una. Se comprueba pasando VMs de mas y viendo que el
  // texto no se mueve -- el generador ni siquiera las recibe.
  const conVms = nftGenerator.buildRulesetText({
    tableName: 'cibercp',
    bridges: [BRIDGE],
    perfil: { usaRuteoPorMarca: true },
    vms: Array.from({ length: 40 }, (_, i) => ({ id: i, private_ip: `172.21.0.${i + 2}` }))
  })
  assert.equal(conVms, ruleset())
})

test('sin ruteo por marca no se emite la cadena premark', () => {
  // Una marca de mas rutea por una tabla que no existe: peor que no marcar.
  const t = ruleset({ perfil: { usaRuteoPorMarca: false } })
  assert.doesNotMatch(t, /premark/)
  assert.doesNotMatch(t, /meta mark set/)
})

test('con ruteo por marca no se marca lo que va al propio bridge', () => {
  // Marcarlo lo mandaria por el tunel, y la VM perderia el gateway del host.
  assert.match(ruleset(), /iifname "ciberlan" ip daddr != 172\.21\.0\.0\/24 counter meta mark set/)
})

test('un bridge sin subred no emite masquerade en vez de emitirlo mal', () => {
  // Una regla de masquerade sin `ip saddr` NATearia todo lo que pase por el
  // hook, incluido el trafico del propio host.
  const t = ruleset({ bridges: [{ ...BRIDGE, subnet_cidr: null }] })
  assert.doesNotMatch(t, /masquerade/)
})

test('un bridge deshabilitado no genera ninguna regla', () => {
  const t = ruleset({ bridges: [{ ...BRIDGE, enabled: 0 }] })
  assert.doesNotMatch(t, /ciberlan/)
})

test('el perfil por defecto marca, porque es lo que necesita el host', () => {
  // Sin fila en la base tambien: un default que deja las sesiones sin internet
  // es un default que nadie descubre hasta que alguien se queja.
  assert.equal(networkSettings.perfilDesde(null).usaRuteoPorMarca, true)
  assert.equal(networkSettings.perfilDesde({}).usaRuteoPorMarca, true)
  // MySQL devuelve 0/1, no booleanos.
  assert.equal(networkSettings.perfilDesde({ uses_mark_routing: 0 }).usaRuteoPorMarca, false)
  assert.equal(networkSettings.perfilDesde({ uses_mark_routing: 1 }).usaRuteoPorMarca, true)
})

test('rangoDe no se equivoca con las redes privadas', () => {
  // `&` y `<<` operan sobre int32 CON SIGNO: cualquier red con el primer octeto
  // >= 128 sale negativa si no se fuerza `>>> 0` en las dos puntas.
  assert.deepEqual(nftGenerator.rangoDe('172.21.0.0/24'), [2887057408, 2887057663])
  assert.deepEqual(nftGenerator.rangoDe('192.168.1.1'), [3232235777, 3232235777])
  assert.equal(nftGenerator.rangoDe('no-es-una-ip'), null)
})
