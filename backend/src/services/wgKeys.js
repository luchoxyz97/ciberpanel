'use strict'

const crypto = require('node:crypto')

/**
 * Pares de claves WireGuard, sin lanzar procesos.
 *
 * WireGuard usa X25519 crudo: 32 bytes en base64, que es lo que salen los 44
 * caracteres de un `PrivateKey =`. Node genera X25519 nativamente, asi que no
 * hace falta `wg genkey` -- son dos procesos menos por cada peer que se crea.
 *
 * La extraccion es por sufijo y no por parseo de ASN.1 porque para X25519 los
 * dos envoltorios DER tienen largo FIJO: 48 bytes el PKCS#8 y 44 el SPKI, con
 * los 32 crudos siempre al final. No hay campos de largo variable que puedan
 * correr el offset.
 *
 * El *clamping* de RFC 7748 no hay que aplicarlo a mano: X25519 lo hace al
 * multiplicar, tanto en Node como en WireGuard, asi que la privada que devuelve
 * Node y la publica que deriva coinciden con lo que calcula `wg pubkey` sobre
 * esa misma privada. Verificado, y hay un test que lo sostiene
 * (`test/wgKeys.test.js`): si alguna vez dejara de ser cierto, se romperia de
 * la peor forma posible -- un .conf que parece bien pero no negocia nunca.
 */

const RAW_KEY_BYTES = 32
const PKCS8_DER_BYTES = 48
const SPKI_DER_BYTES = 44

function generateKeyPair () {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519')

  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' })
  const spki = publicKey.export({ type: 'spki', format: 'der' })

  // Si Node cambiara el envoltorio, es mejor romper aca que emitir una clave
  // truncada que el cliente acepta y con la que el tunel nunca levanta.
  if (pkcs8.length !== PKCS8_DER_BYTES || spki.length !== SPKI_DER_BYTES) {
    throw new Error(
      `Envoltorio DER inesperado para X25519 (pkcs8=${pkcs8.length}, spki=${spki.length}): ` +
      'no se puede extraer la clave cruda por sufijo'
    )
  }

  return {
    privateKey: pkcs8.subarray(pkcs8.length - RAW_KEY_BYTES).toString('base64'),
    publicKey: spki.subarray(spki.length - RAW_KEY_BYTES).toString('base64')
  }
}

/** La publica que corresponde a una privada en base64, sin llamar a `wg`. */
function publicKeyFrom (privateKeyB64) {
  const raw = Buffer.from(privateKeyB64, 'base64')
  if (raw.length !== RAW_KEY_BYTES) {
    throw new Error(`Clave privada invalida: ${raw.length} bytes, se esperaban ${RAW_KEY_BYTES}`)
  }

  // Se reconstruye el PKCS#8 pegandole el prefijo fijo a los 32 bytes crudos.
  const prefix = Buffer.from('302e020100300506032b656e04220420', 'hex')
  const keyObject = crypto.createPrivateKey({
    key: Buffer.concat([prefix, raw]),
    format: 'der',
    type: 'pkcs8'
  })

  const spki = crypto.createPublicKey(keyObject).export({ type: 'spki', format: 'der' })
  return spki.subarray(spki.length - RAW_KEY_BYTES).toString('base64')
}

/** Una clave de WireGuard bien formada: 32 bytes exactos en base64. */
function isValidKey (b64) {
  if (typeof b64 !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(b64)) return false
  return Buffer.from(b64, 'base64').length === RAW_KEY_BYTES
}

module.exports = { generateKeyPair, publicKeyFrom, isValidKey, RAW_KEY_BYTES }
