'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { revisarIpDeSalida } = require('../src/routes/networkBridges')

/**
 * La direccion con la que salen a internet TODAS las VMs en NAT compartida.
 *
 * Merece prueba propia por como falla: una equivocacion aca no da ningun error.
 * El ruleset sale valido, `nft` lo acepta, la pantalla dice que se aplico -- y
 * todas las maquinas del panel se quedan sin internet a la vez, porque el SNAT
 * traduce a una direccion de origen que no vuelve. Es el tipo de rotura que se
 * diagnostica mirando el lugar equivocado durante una hora.
 *
 * Hasta 2026-08-13 el campo era texto libre, sin ninguna comprobacion.
 */

test('una IP asignada a una VM se rechaza: es siempre un error', () => {
  // No es un caso de uso raro que convenga permitir con un aviso: serian dos
  // cosas reclamando la misma direccion, y la que pierde es la VM del cliente.
  const r = revisarIpDeSalida('38.180.186.12', { ip_address: '38.180.186.12', status: 'assigned' })
  assert.ok(r.error)
  assert.match(r.error, /asignada a una VM/)
  assert.deepEqual(r.warnings, [])
})

test('una IP libre o reservada del pool pasa sin decir nada', () => {
  for (const status of ['free', 'reserved']) {
    const r = revisarIpDeSalida('38.244.199.186', { ip_address: '38.244.199.186', status })
    assert.equal(r.error, null, status)
    assert.deepEqual(r.warnings, [], status)
  }
})

test('una IP que no esta en el pool avisa, pero NO se rechaza', () => {
  // Rechazarla impediria configurar un servidor cuyo pool todavia no se cargo
  // -- una instalacion nueva, antes de importar las IPs-- que es exactamente el
  // momento en que hay que poder tocar esto.
  const r = revisarIpDeSalida('203.0.113.7', undefined)
  assert.equal(r.error, null)
  assert.equal(r.warnings.length, 1)
  assert.match(r.warnings[0], /no esta en el pool/)
  // El aviso nombra la direccion: leerlo suelto en una respuesta tiene que
  // alcanzar para saber cual es.
  assert.match(r.warnings[0], /203\.0\.113\.7/)
})

test('sin direccion no hay nada que revisar', () => {
  // Un bridge en modo `dedicated_ip` no tiene salida NAT, y un PATCH que no
  // toca el campo tampoco: los dos llegan aca con vacio y no pueden fallar.
  for (const vacio of [null, undefined, '']) {
    assert.deepEqual(revisarIpDeSalida(vacio, undefined), { error: null, warnings: [] })
  }
})
