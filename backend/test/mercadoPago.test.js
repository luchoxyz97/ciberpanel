'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

/**
 * Que protege este test.
 *
 * La firma del webhook es el unico candado que separa "un endpoint publico" de
 * "un endpoint publico que acredita saldo a quien lo llame". Y es un candado
 * silencioso: si `validarFirma` devolviera `true` de mas, nada falla, nada se
 * loguea y nadie se entera hasta que alguien se regala mil creditos.
 *
 * El manifiesto de Mercado Pago tiene tres detalles que se pasan por alto con
 * facilidad, y cada uno rompe la validacion de una forma distinta:
 *
 *   - el `data.id` va en MINUSCULAS,
 *   - el punto y coma FINAL forma parte del texto firmado,
 *   - los campos ausentes se omiten enteros, pero el orden nunca cambia.
 *
 * Los tres estan fijados abajo. Tambien esta fijado que sin `MP_WEBHOOK_SECRET`
 * la respuesta sea `false` y no `true`: fallar abierto ahi seria peor que no
 * tener la funcionalidad.
 */

const SECRETO = 'secreto-de-prueba'

function cargarServicio ({ webhookSecret = SECRETO } = {}) {
  const rutaConfig = require.resolve('../src/config')
  const rutaMp = require.resolve('../src/services/mercadoPago')

  const configReal = require('../src/config')
  const anterior = require.cache[rutaConfig]

  require.cache[rutaConfig] = {
    id: rutaConfig,
    filename: rutaConfig,
    loaded: true,
    exports: {
      ...configReal,
      payments: {
        mercadoPago: {
          accessToken: 'APP_USR-token-de-prueba',
          webhookSecret,
          apiPublicUrl: 'https://api-vms.ejemplo.com',
          timeoutMs: 1000
        }
      }
    }
  }

  delete require.cache[rutaMp]
  const servicio = require('../src/services/mercadoPago')

  const restaurar = () => {
    if (anterior) require.cache[rutaConfig] = anterior
    else delete require.cache[rutaConfig]
    delete require.cache[rutaMp]
  }

  return { servicio, restaurar }
}

/** Firma como lo hace Mercado Pago, para poder verificar contra eso. */
function firmar ({ dataId, requestId, ts, secreto = SECRETO }) {
  let manifiesto = `id:${String(dataId).toLowerCase()};`
  if (requestId) manifiesto += `request-id:${requestId};`
  manifiesto += `ts:${ts};`
  const v1 = crypto.createHmac('sha256', secreto).update(manifiesto).digest('hex')
  return `ts=${ts},v1=${v1}`
}

test('una firma legitima se acepta', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: '1234567890', requestId: 'req-1', ts: '1704908010' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'req-1', dataId: '1234567890' }), true)
  } finally { restaurar() }
})

test('una firma de otro secreto se rechaza', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: '123', requestId: 'req-1', ts: '1', secreto: 'otro-secreto' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'req-1', dataId: '123' }), false)
  } finally { restaurar() }
})

test('cambiar el id del pago invalida la firma', () => {
  // Es el ataque concreto: tomar un aviso legitimo y apuntarlo a otro pago.
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: '111', requestId: 'req-1', ts: '1' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'req-1', dataId: '222' }), false)
  } finally { restaurar() }
})

test('cambiar el request-id invalida la firma', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: '111', requestId: 'req-1', ts: '1' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'req-2', dataId: '111' }), false)
  } finally { restaurar() }
})

test('el id del pago se pasa a minusculas antes de firmar', () => {
  // Mercado Pago manda los alfanumericos en minuscula en el manifiesto aunque
  // el aviso los traiga en mayuscula. Sin el `toLowerCase()`, la validacion
  // falla para esos avisos y los pagos quedan `pending` sin motivo aparente.
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: 'abc-123', requestId: 'req-1', ts: '1' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'req-1', dataId: 'ABC-123' }), true)
  } finally { restaurar() }
})

test('sin request-id el manifiesto omite ese campo entero', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: '111', requestId: null, ts: '1' })
    assert.equal(servicio.validarFirma({ signature, requestId: null, dataId: '111' }), true)
  } finally { restaurar() }
})

test('sin encabezado de firma se rechaza', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    assert.equal(servicio.validarFirma({ signature: null, requestId: 'r', dataId: '1' }), false)
    assert.equal(servicio.validarFirma({ signature: 'basura', requestId: 'r', dataId: '1' }), false)
    assert.equal(servicio.validarFirma({ signature: 'ts=1', requestId: 'r', dataId: '1' }), false)
  } finally { restaurar() }
})

test('sin data.id se rechaza', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    const signature = firmar({ dataId: '111', requestId: 'r', ts: '1' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'r', dataId: null }), false)
  } finally { restaurar() }
})

test('EL QUE IMPORTA: sin MP_WEBHOOK_SECRET se rechaza, no se deja pasar', () => {
  // Fallar abierto acá convierte el webhook en un endpoint público que
  // acredita saldo a quien lo llame. El síntoma de fallar cerrado (los pagos
  // quedan `pending`) es visible y se arregla poniendo la variable.
  const { servicio, restaurar } = cargarServicio({ webhookSecret: null })
  try {
    const signature = firmar({ dataId: '111', requestId: 'r', ts: '1' })
    assert.equal(servicio.validarFirma({ signature, requestId: 'r', dataId: '111' }), false)
  } finally { restaurar() }
})

test('una firma de largo distinto no rompe timingSafeEqual', () => {
  // `crypto.timingSafeEqual` TIRA si los buffers miden distinto, y un `v1`
  // corto llega desde afuera: sin comparar longitudes primero, cualquiera
  // voltea el proceso mandando `v1=x`.
  const { servicio, restaurar } = cargarServicio()
  try {
    assert.equal(servicio.validarFirma({ signature: 'ts=1,v1=x', requestId: 'r', dataId: '1' }), false)
  } finally { restaurar() }
})

test('los estados de Mercado Pago se traducen a los del panel', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    assert.equal(servicio.mapearEstado('approved'), 'approved')
    assert.equal(servicio.mapearEstado('rejected'), 'rejected')
    assert.equal(servicio.mapearEstado('cancelled'), 'cancelled')
    assert.equal(servicio.mapearEstado('refunded'), 'refunded')
    assert.equal(servicio.mapearEstado('charged_back'), 'refunded')
    // Un pago en proceso NO es un pago aprobado. Si esto se cayera del lado de
    // `approved`, el panel acreditaria saldo por una transferencia que todavia
    // no llego -- y puede no llegar nunca.
    assert.equal(servicio.mapearEstado('in_process'), 'pending')
    assert.equal(servicio.mapearEstado('pending'), 'pending')
    assert.equal(servicio.mapearEstado('authorized'), 'pending')
    // Un estado que Mercado Pago agregue mañana no puede acreditar por defecto.
    assert.equal(servicio.mapearEstado('algo_nuevo'), 'pending')
  } finally { restaurar() }
})

test('describe() no filtra el access token entero', () => {
  const { servicio, restaurar } = cargarServicio()
  try {
    const d = servicio.describe()
    assert.equal(d.configured, true)
    assert.equal(d.webhook_secret_set, true)
    assert.equal(JSON.stringify(d).includes('APP_USR-token-de-prueba'), false)
  } finally { restaurar() }
})
