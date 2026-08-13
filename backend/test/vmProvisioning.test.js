'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const vmProvisioning = require('../src/services/vmProvisioning')

const { pidePublica, clasificarParaMigracion } = vmProvisioning

/**
 * Las reglas puras de `vmProvisioning`. El resto del modulo toca libvirt,
 * `qemu-img` y la base, y no se puede probar sin el host: lo que si se puede
 * -- y es donde estuvo el bug-- son las decisiones.
 */

test('pidePublica: el checkbox del usuario alcanza', () => {
  assert.equal(pidePublica({ public_ip: true }, 'nat_shared'), true)
})

test('pidePublica: elegir una IP concreta del pool tambien cuenta', () => {
  // Es la via del administrador: no marca `public_ip`, elige cual dar.
  assert.equal(pidePublica({ ip_pool_id: 7 }, 'nat_shared'), true)
})

test('pidePublica: en el bridge legacy la publica es obligatoria', () => {
  assert.equal(pidePublica({}, 'dedicated_ip'), true)
})

test('pidePublica: sin nada de eso, la VM va por NAT', () => {
  assert.equal(pidePublica({}, 'nat_shared'), false)
  assert.equal(pidePublica({ public_ip: false }, 'nat_shared'), false)
})

test('pidePublica: el modelo NUEVO con publica no depende del bridge', () => {
  // La regresion que originaba el bug de facturacion: una VM con IP publica del
  // pool vive en un bridge `nat_shared`, asi que mirar solo el modo del bridge
  // daba `false` y la IP se entregaba sin cobrarse. Este es el caso exacto.
  assert.equal(pidePublica({ public_ip: true }, 'nat_shared'), true)
  assert.notEqual(pidePublica({ public_ip: true }, 'nat_shared'), 'nat_shared' === 'dedicated_ip')
})

const NAT = { mode: 'nat_shared' }
const LEGACY = { mode: 'dedicated_ip' }
const corriendo = (extra) => ({ last_known_state: 'running', ip_pool_id: 3, ...extra })

test('clasificarParaMigracion: una VM en NAT con publica es migrable', () => {
  assert.equal(clasificarParaMigracion(corriendo(), NAT), 'ok')
})

test('clasificarParaMigracion: la VM legacy queda afuera', () => {
  // La IP esta configurada adentro del huesped: soltarla no es cambiar reglas
  // del host. Es EL caso que no puede colarse en el lote automatico.
  assert.equal(clasificarParaMigracion(corriendo(), LEGACY), 'legacy_dedicated_ip')
})

test('clasificarParaMigracion: sin IP publica no hay nada que migrar', () => {
  assert.equal(clasificarParaMigracion(corriendo({ ip_pool_id: null }), NAT), 'no_public_ip')
})

test('clasificarParaMigracion: no se toca una VM con una operacion en curso', () => {
  for (const estado of ['provisioning', 'deleting']) {
    assert.equal(clasificarParaMigracion(corriendo({ last_known_state: estado }), NAT), 'operation_in_progress')
  }
})

test('clasificarParaMigracion: una VM que ya no existe se saltea, no revienta', () => {
  // Pasa de verdad: entre listar candidatas y tocarlas, alguien puede borrar una.
  assert.equal(clasificarParaMigracion(undefined, NAT), 'not_found')
})

test('clasificarParaMigracion: sin bridge se trata como migrable, no como legacy', () => {
  // `network_bridge_id` nulo no puede significar "legacy": el legado es
  // exactamente lo contrario, un bridge presente y en modo dedicated_ip.
  assert.equal(clasificarParaMigracion(corriendo(), null), 'ok')
})
