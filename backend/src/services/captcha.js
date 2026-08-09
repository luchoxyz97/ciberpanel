'use strict'

const config = require('../config')
const { ApiError } = require('../utils/errors')

/**
 * Verificacion de reCAPTCHA v3 para los formularios publicos.
 *
 * ------------------------------------------------------------------------
 * QUE PROBLEMA RESUELVE, Y CUAL NO
 * ------------------------------------------------------------------------
 *
 * El unico freno que tenian el registro y el "olvide mi contraseña" era
 * `express-rate-limit`, que cuenta por IP. Eso acota a quien insiste desde una
 * direccion y no toca a quien rota direcciones -- que es exactamente lo que hace
 * cualquier bot que valga la pena frenar. El captcha es la otra mitad: no mide
 * cuantas veces viniste, mide si sos un navegador con una persona atras.
 *
 * Los dos siguen haciendo falta. El captcha no frena a un humano decidido, y el
 * rate limit no frena a mil IPs distintas.
 *
 * ------------------------------------------------------------------------
 * LAS CUATRO CONDICIONES
 * ------------------------------------------------------------------------
 *
 * Google contesta con mas de un `success`, y quedarse solo con ese campo deja
 * tres agujeros abiertos:
 *
 *  1. `success` -- el token es valido y no se uso antes.
 *  2. `score >= minScore` -- v3 no rechaza nada por su cuenta: siempre devuelve
 *     `success: true` para un token bien formado y deja la decision del lado del
 *     sitio. Sin comparar el puntaje, el captcha no rechaza absolutamente nada.
 *     Este es el error clasico de las integraciones de v3.
 *  3. `action` igual a la esperada -- los tokens no estan atados a un formulario.
 *     Sin comprobarlo, un token sacado del login (que cualquiera puede pedir a
 *     mano, mil veces) sirve para registrar mil cuentas.
 *  4. `hostname` del panel -- impide que alguien monte una pagina propia con
 *     nuestra clave de sitio y use sus tokens contra nuestra API.
 *
 * ------------------------------------------------------------------------
 * SIN CLAVES NO HAY CAPTCHA
 * ------------------------------------------------------------------------
 *
 * `isConfigured()` es el mismo molde que `mailer.isConfigured()`: la
 * funcionalidad se ofrece si esta configurada y no existe si no. Es lo que hace
 * que este cambio no rompa ningun despliegue -- incluido el de desarrollo, donde
 * nadie va a cargar claves de Google para probar el alta de una VM.
 */

const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify'

function isConfigured () {
  return Boolean(config.captcha.siteKey && config.captcha.secretKey)
}

/**
 * Lo que necesita saber la pantalla de login ANTES de que exista un token, y lo
 * que ve el superadmin en Ajustes. La clave del sitio es publica por diseño --
 * viaja en el HTML de cualquier pagina con reCAPTCHA--; la secreta no sale nunca.
 */
function describe () {
  return {
    configured: isConfigured(),
    provider: isConfigured() ? 'recaptcha' : null,
    site_key: config.captcha.siteKey,
    min_score: config.captcha.minScore,
    fail_open: config.captcha.failOpen
  }
}

/**
 * El `hostname` que Google reporta contra el dominio del panel.
 *
 * Sale de `PANEL_PUBLIC_URL` y no de `req.get('host')`, por la misma razon que
 * los enlaces de verificacion: un encabezado que manda el cliente no puede ser
 * lo que valida al cliente.
 *
 * Si `PANEL_PUBLIC_URL` no esta configurada, esta comprobacion se saltea en vez
 * de rechazar todo: es una variable opcional, y un panel sin ella igual tiene
 * que poder usar captcha. Las otras tres condiciones siguen valiendo.
 */
function hostnameEsperado () {
  if (!config.mail.panelPublicUrl) return null
  try {
    return new URL(config.mail.panelPublicUrl).hostname
  } catch {
    return null
  }
}

/**
 * Devuelve `{ ok, motivo, score }`. NO lanza: quien decide que hacer con un
 * rechazo es el middleware, que es el que sabe a que formulario pertenece.
 */
async function verificar (token, { action, ip } = {}) {
  if (!isConfigured()) return { ok: true, motivo: 'sin-captcha' }
  if (!token) return { ok: false, motivo: 'sin-token' }

  const cuerpo = new URLSearchParams({ secret: config.captcha.secretKey, response: token })
  // La IP es opcional para Google y mejora su puntaje. Es la del cliente real
  // gracias al `trust proxy` de `app.js`, que la saca de CF-Connecting-IP.
  if (ip) cuerpo.set('remoteip', ip)

  let data
  try {
    const res = await fetch(VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: cuerpo,
      signal: AbortSignal.timeout(config.captcha.timeoutMs)
    })
    if (!res.ok) throw new Error(`siteverify respondio ${res.status}`)
    data = await res.json()
  } catch (err) {
    // Google no contesto. Ver el encabezado: se rechaza salvo que se haya
    // pedido lo contrario a proposito.
    console.error('[captcha] no se pudo verificar contra Google:', err.message)
    return config.captcha.failOpen
      ? { ok: true, motivo: 'google-caido-fail-open' }
      : { ok: false, motivo: 'google-caido' }
  }

  if (!data.success) return { ok: false, motivo: 'token-invalido', detalle: data['error-codes'] }

  // La condicion 3. Se compara solo si el token trae accion: los tokens de v2
  // no la traen, y este mismo servicio tiene que poder validar uno si algun dia
  // se agrega el desafio visible como respaldo.
  if (action && data.action && data.action !== action) {
    return { ok: false, motivo: 'accion-distinta', detalle: data.action }
  }

  const esperado = hostnameEsperado()
  if (esperado && data.hostname && data.hostname !== esperado) {
    return { ok: false, motivo: 'dominio-ajeno', detalle: data.hostname }
  }

  // La condicion 2, y la que de verdad rechaza. `score` puede venir undefined si
  // algun dia esto valida un token que no es de v3; en ese caso no se inventa un
  // puntaje, se acepta -- ya paso las otras tres.
  const score = typeof data.score === 'number' ? data.score : null
  if (score !== null && score < config.captcha.minScore) {
    return { ok: false, motivo: 'puntaje-bajo', score }
  }

  return { ok: true, motivo: 'ok', score }
}

/** Lanza 400 si no pasa. Lo usa el middleware. */
async function assertValido (token, opts) {
  const r = await verificar(token, opts)
  if (r.ok) return r

  // Un solo mensaje para todos los motivos, a proposito: decirle a un bot si
  // fallo por puntaje, por accion o por dominio es contarle como afinar el
  // proximo intento. El detalle queda del lado del servidor.
  console.warn(`[captcha] rechazado (${r.motivo})`, r.detalle ?? r.score ?? '')
  throw ApiError.badRequestKey('errors.captcha.failed')
}

module.exports = { isConfigured, describe, verificar, assertValido }
