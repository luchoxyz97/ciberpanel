'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')

const wgKeys = require('../src/services/wgKeys')

/**
 * Este archivo existe por UNA razon concreta: `wgKeys` no usa `wg genkey`, sino
 * que genera X25519 con Node y extrae los 32 bytes crudos por sufijo del DER.
 * Es mas rapido y no lanza procesos, pero se apoya en dos supuestos --el largo
 * fijo del envoltorio DER y el clamping de RFC 7748-- que no son visibles en el
 * codigo. Si alguno dejara de valer, el sintoma seria el peor posible: un .conf
 * que parece correcto, que el cliente acepta sin quejarse, y con el que el tunel
 * simplemente nunca negocia.
 *
 * La comprobacion es contra `wg pubkey`, que es la implementacion de referencia.
 */

function tieneWg () {
  try {
    execFileSync('wg', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

test('generateKeyPair produce claves con el formato de WireGuard', () => {
  for (let i = 0; i < 50; i++) {
    const { publicKey, privateKey } = wgKeys.generateKeyPair()
    assert.ok(wgKeys.isValidKey(publicKey), `publica invalida: ${publicKey}`)
    assert.ok(wgKeys.isValidKey(privateKey), `privada invalida: ${privateKey}`)
    assert.equal(Buffer.from(publicKey, 'base64').length, 32)
    assert.notEqual(publicKey, privateKey)
  }
})

test('las claves no se repiten', () => {
  const vistas = new Set()
  for (let i = 0; i < 200; i++) vistas.add(wgKeys.generateKeyPair().privateKey)
  assert.equal(vistas.size, 200)
})

test('publicKeyFrom deriva la misma publica que generateKeyPair', () => {
  for (let i = 0; i < 50; i++) {
    const { publicKey, privateKey } = wgKeys.generateKeyPair()
    assert.equal(wgKeys.publicKeyFrom(privateKey), publicKey)
  }
})

test('`wg pubkey` deriva la misma publica que Node', { skip: !tieneWg() && 'wg no esta instalado' }, () => {
  for (let i = 0; i < 50; i++) {
    const { publicKey, privateKey } = wgKeys.generateKeyPair()
    const deWg = execFileSync('wg', ['pubkey'], { input: privateKey, encoding: 'utf8' }).trim()
    assert.equal(deWg, publicKey, `desacuerdo con wg pubkey para la privada ${privateKey}`)
  }
})

test('isValidKey rechaza lo que no es una clave de 32 bytes', () => {
  assert.equal(wgKeys.isValidKey(''), false)
  assert.equal(wgKeys.isValidKey(null), false)
  assert.equal(wgKeys.isValidKey('no-es-base64!!'), false)
  // 31 bytes: base64 valido, largo incorrecto.
  assert.equal(wgKeys.isValidKey(Buffer.alloc(31).toString('base64')), false)
  // 33 bytes.
  assert.equal(wgKeys.isValidKey(Buffer.alloc(33).toString('base64')), false)
  assert.equal(wgKeys.isValidKey(Buffer.alloc(32).toString('base64')), true)
})

test('publicKeyFrom rechaza una privada de largo incorrecto', () => {
  assert.throws(() => wgKeys.publicKeyFrom(Buffer.alloc(16).toString('base64')), /se esperaban 32/)
})
