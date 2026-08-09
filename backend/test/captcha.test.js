'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

/**
 * Que protege este test.
 *
 * La integracion de reCAPTCHA v3 tiene un modo de fallo que **no da error**: el
 * captcha queda instalado, el formulario pide el token, Google lo valida... y
 * no rechaza absolutamente nada. Pasa cuando uno se queda con `success` y no
 * compara el `score`, porque v3 devuelve `success: true` para cualquier token
 * bien formado y deja la decision del lado del sitio. Es el error clasico, y
 * desde afuera se ve exactamente igual que un captcha que funciona.
 *
 * Los otros dos que se fijan aca tampoco avisan cuando estan mal:
 *
 *   - Si no se compara la `action`, un token pedido en el login -- que cualquiera
 *     puede sacar a mano, mil veces-- sirve para registrar mil cuentas.
 *   - Si Google no contesta y se deja pasar, hay una ventana de barra libre
 *     justo cuando nadie esta mirando.
 *
 * `fetch` se sustituye por uno de mentira: el test no habla con Google.
 */

/** Carga `captcha.js` con una config a medida y un `fetch` controlado. */
function cargarServicio ({ config: extra = {}, respuesta = null, tira = null }) {
  const rutaConfig = require.resolve('../src/config')
  const rutaCaptcha = require.resolve('../src/services/captcha')

  const configReal = require('../src/config')
  const anterior = require.cache[rutaConfig]

  require.cache[rutaConfig] = {
    id: rutaConfig,
    filename: rutaConfig,
    loaded: true,
    exports: {
      ...configReal,
      mail: { ...configReal.mail, panelPublicUrl: 'https://vms.ejemplo.com' },
      captcha: {
        siteKey: 'clave-publica',
        secretKey: 'clave-secreta',
        minScore: 0.5,
        failOpen: false,
        timeoutMs: 1000,
        ...extra
      }
    }
  }

  delete require.cache[rutaCaptcha]
  const servicio = require('../src/services/captcha')

  const fetchReal = global.fetch
  const llamadas = []
  global.fetch = async (url, opts) => {
    llamadas.push({ url, body: String(opts.body) })
    if (tira) throw tira
    return { ok: true, json: async () => respuesta }
  }

  const restaurar = () => {
    global.fetch = fetchReal
    if (anterior) require.cache[rutaConfig] = anterior
    else delete require.cache[rutaConfig]
    delete require.cache[rutaCaptcha]
  }

  return { servicio, llamadas, restaurar }
}

/** La respuesta tipica de un token legitimo. */
const BUENA = { success: true, score: 0.9, action: 'login', hostname: 'vms.ejemplo.com' }

test('un token bueno pasa', async () => {
  const { servicio, restaurar } = cargarServicio({ respuesta: BUENA })
  try {
    const r = await servicio.verificar('tok', { action: 'login' })
    assert.equal(r.ok, true)
    assert.equal(r.score, 0.9)
  } finally { restaurar() }
})

test('EL QUE IMPORTA: un puntaje por debajo del minimo se rechaza aunque success sea true', async () => {
  // v3 nunca dice que no por su cuenta. Si esto deja de rechazar, el captcha
  // sigue instalado y no frena nada.
  const { servicio, restaurar } = cargarServicio({ respuesta: { ...BUENA, score: 0.1 } })
  try {
    const r = await servicio.verificar('tok', { action: 'login' })
    assert.equal(r.ok, false)
    assert.equal(r.motivo, 'puntaje-bajo')
  } finally { restaurar() }
})

test('el puntaje se compara contra el umbral configurado, no contra uno fijo', async () => {
  const { servicio, restaurar } = cargarServicio({ config: { minScore: 0.9 }, respuesta: { ...BUENA, score: 0.7 } })
  try {
    assert.equal((await servicio.verificar('tok', { action: 'login' })).ok, false)
  } finally { restaurar() }
})

test('justo en el umbral pasa', async () => {
  const { servicio, restaurar } = cargarServicio({ config: { minScore: 0.5 }, respuesta: { ...BUENA, score: 0.5 } })
  try {
    assert.equal((await servicio.verificar('tok', { action: 'login' })).ok, true)
  } finally { restaurar() }
})

test('un token de otra accion no sirve', async () => {
  // El token dice `login` y se lo presenta en el registro.
  const { servicio, restaurar } = cargarServicio({ respuesta: BUENA })
  try {
    const r = await servicio.verificar('tok', { action: 'register' })
    assert.equal(r.ok, false)
    assert.equal(r.motivo, 'accion-distinta')
  } finally { restaurar() }
})

test('un token emitido en otro dominio no sirve', async () => {
  const { servicio, restaurar } = cargarServicio({ respuesta: { ...BUENA, hostname: 'sitio-del-atacante.com' } })
  try {
    const r = await servicio.verificar('tok', { action: 'login' })
    assert.equal(r.ok, false)
    assert.equal(r.motivo, 'dominio-ajeno')
  } finally { restaurar() }
})

test('un token invalido para Google se rechaza', async () => {
  const { servicio, restaurar } = cargarServicio({ respuesta: { success: false, 'error-codes': ['timeout-or-duplicate'] } })
  try {
    assert.equal((await servicio.verificar('tok', { action: 'login' })).ok, false)
  } finally { restaurar() }
})

test('sin token se rechaza sin molestar a Google', async () => {
  const { servicio, llamadas, restaurar } = cargarServicio({ respuesta: BUENA })
  try {
    const r = await servicio.verificar('', { action: 'login' })
    assert.equal(r.ok, false)
    assert.equal(r.motivo, 'sin-token')
    assert.equal(llamadas.length, 0)
  } finally { restaurar() }
})

test('si Google no contesta se rechaza (fail closed por defecto)', async () => {
  const { servicio, restaurar } = cargarServicio({ tira: new Error('ETIMEDOUT') })
  try {
    const r = await servicio.verificar('tok', { action: 'login' })
    assert.equal(r.ok, false)
    assert.equal(r.motivo, 'google-caido')
  } finally { restaurar() }
})

test('con RECAPTCHA_FAIL_OPEN se deja pasar si Google no contesta', async () => {
  const { servicio, restaurar } = cargarServicio({ config: { failOpen: true }, tira: new Error('ETIMEDOUT') })
  try {
    assert.equal((await servicio.verificar('tok', { action: 'login' })).ok, true)
  } finally { restaurar() }
})

test('sin claves configuradas no hay captcha: pasa y no llama a Google', async () => {
  // Es lo que hace que este cambio no rompa ningun despliegue existente.
  const { servicio, llamadas, restaurar } = cargarServicio({ config: { siteKey: null, secretKey: null } })
  try {
    assert.equal(servicio.isConfigured(), false)
    const r = await servicio.verificar(undefined, { action: 'login' })
    assert.equal(r.ok, true)
    assert.equal(r.motivo, 'sin-captcha')
    assert.equal(llamadas.length, 0)
  } finally { restaurar() }
})

test('describe() nunca devuelve la clave secreta', async () => {
  const { servicio, restaurar } = cargarServicio({})
  try {
    const d = servicio.describe()
    assert.equal(d.site_key, 'clave-publica')
    assert.equal(JSON.stringify(d).includes('clave-secreta'), false)
  } finally { restaurar() }
})

test('la clave secreta y la IP viajan en el cuerpo, no en la URL', async () => {
  // En la query string terminarian en los logs de cualquier proxy intermedio.
  const { servicio, llamadas, restaurar } = cargarServicio({ respuesta: BUENA })
  try {
    await servicio.verificar('tok', { action: 'login', ip: '1.2.3.4' })
    assert.equal(llamadas[0].url.includes('clave-secreta'), false)
    assert.ok(llamadas[0].body.includes('secret=clave-secreta'))
    assert.ok(llamadas[0].body.includes('remoteip=1.2.3.4'))
  } finally { restaurar() }
})
