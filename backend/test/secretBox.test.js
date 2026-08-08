'use strict'

// Antes de cualquier require: `config` lee process.env al cargarse, y dotenv no
// pisa una variable que ya exista.
process.env.VPN_KEY_SECRET = require('node:crypto').randomBytes(32).toString('base64')

const test = require('node:test')
const assert = require('node:assert/strict')

const secretBox = require('../src/services/secretBox')

test('lo cifrado se recupera igual', () => {
  const claves = ['aA1+/bB2cC3dD4eE5fF6gG7hH8iI9jJ0kK1lL2mM3n=', '', 'con acentos: ñáé', 'x'.repeat(4096)]
  for (const claro of claves) {
    assert.equal(secretBox.open(secretBox.seal(claro)), claro)
  }
})

test('dos cifrados del mismo texto son distintos (IV aleatorio)', () => {
  const a = secretBox.seal('misma cosa')
  const b = secretBox.seal('misma cosa')
  assert.notEqual(a, b)
  assert.equal(secretBox.open(a), secretBox.open(b))
})

test('el formato es iv:tag:ciphertext', () => {
  const partes = secretBox.seal('x').split(':')
  assert.equal(partes.length, 3)
  assert.equal(Buffer.from(partes[0], 'base64').length, 12) // IV de GCM
  assert.equal(Buffer.from(partes[1], 'base64').length, 16) // etiqueta de GCM
})

test('un ciphertext manipulado FALLA en vez de devolver basura', () => {
  // Es la razon de usar GCM y no CBC/CTR: sin autenticacion, esto devolveria
  // bytes cualesquiera que terminarian escritos en un .conf que no conecta y no
  // dice por que.
  const sellado = secretBox.seal('clave privada importante')
  const [iv, tag, ct] = sellado.split(':')

  const alterado = Buffer.from(ct, 'base64')
  alterado[0] ^= 0xff

  assert.throws(() => secretBox.open(`${iv}:${tag}:${alterado.toString('base64')}`))
})

test('una etiqueta manipulada tambien falla', () => {
  const [iv, tag, ct] = secretBox.seal('x').split(':')
  const alterada = Buffer.from(tag, 'base64')
  alterada[0] ^= 0xff
  assert.throws(() => secretBox.open(`${iv}:${alterada.toString('base64')}:${ct}`))
})

test('un formato invalido da un error entendible', () => {
  assert.throws(() => secretBox.open('solo-una-parte'), /formato invalido/)
  assert.throws(() => secretBox.open('a:b'), /formato invalido/)
})

test('isConfigured detecta que la clave esta puesta', () => {
  assert.equal(secretBox.isConfigured(), true)
})
