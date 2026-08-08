'use strict'

const nodemailer = require('nodemailer')
const config = require('../config')
const { ApiError } = require('../utils/errors')

/**
 * Correo saliente por SMTP.
 *
 * Se usa nodemailer y no un cliente SMTP propio, y no es por comodidad: las dos
 * defensas que mas importan aca ya estan hechas y probadas ahi. Una es el
 * rechazo de CR/LF en los valores de encabezado -- inyeccion de encabezados,
 * sobre un flujo que arranca en un endpoint PUBLICO sin autenticar-- y la otra
 * es el encoded-word de RFC 2047, sin el cual un asunto con "Contraseña" o
 * "Máquina" llega roto o directo a spam. Escribir eso a mano es poner la
 * defensa contra header injection en codigo propio sin ninguna necesidad.
 *
 * Tampoco un SDK HTTP de proveedor: la configuracion es SMTP en el .env, y un
 * SDK ata el panel a un proveedor concreto.
 *
 * ------------------------------------------------------------------------
 * NADA DE ESTO SE LLAMA DENTRO DE UN REQUEST, salvo la prueba
 * ------------------------------------------------------------------------
 *
 * Los envios reales pasan por `mailQueue`. Tres motivos, y el segundo es el que
 * de verdad decide:
 *
 * 1. Cloudflare corta con 524 toda respuesta que pase de 100 s, y un puerto SMTP
 *    en agujero negro consume el timeout de TCP entero antes de fallar.
 * 2. Si el envio fallara dentro de `POST /auth/register`, la fila del usuario YA
 *    EXISTE y el correo de verificacion se perdio para siempre; el reintento del
 *    usuario cae en la rama anti-enumeracion y le devuelve un 200 "listo" por un
 *    correo que nunca va a llegar. Es el peor modo de falla posible.
 * 3. Un fallo de correo no debe tumbar una operacion de negocio, igual que
 *    `audit.record` no lo hace.
 *
 * La unica excepcion es `POST /settings/smtp/test`, que es sincrono a proposito:
 * el operador necesita el error real del servidor, no un "quedo encolado".
 */

let transporterCache = null

/**
 * Con `host` y `from` alcanza para intentar un envio: usuario y contraseña son
 * opcionales de verdad -- un relay interno o un Postfix local no los piden-- y
 * exigirlos rechazaria configuraciones validas.
 */
function isConfigured () {
  return Boolean(config.mail.host && config.mail.from)
}

/**
 * El mensaje que ve quien tiene que arreglarlo. Nombra las variables que faltan
 * en vez de decir "el correo no esta configurado": el patron es el mismo que ya
 * usa `routes/vpn.js` con `VPN_KEY_SECRET`, y la diferencia entre las dos formas
 * es un viaje al servidor a adivinar.
 */
function assertConfigured () {
  if (isConfigured()) return true
  const faltan = []
  if (!config.mail.host) faltan.push('SMTP_HOST')
  if (!config.mail.from) faltan.push('MAIL_FROM')
  throw ApiError.badRequest(
    `Falta configurar el correo saliente en el .env del backend (${faltan.join(', ')}): ` +
    'sin eso el panel no puede enviar ningún correo. Ver .env.example, y reiniciar el ' +
    'servicio después de editarlo.'
  )
}

function transporter () {
  assertConfigured()
  if (transporterCache) return transporterCache

  transporterCache = nodemailer.createTransport({
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.secure,
    auth: config.mail.user ? { user: config.mail.user, pass: config.mail.password } : undefined,
    tls: { rejectUnauthorized: config.mail.tlsRejectUnauthorized },
    // Los tres plazos, no solo uno: un servidor puede aceptar la conexion y no
    // saludar nunca, o saludar y colgarse a mitad del DATA. Sin `socketTimeout`
    // el envio se queda esperando el tiempo por defecto del sistema operativo.
    connectionTimeout: config.mail.sendTimeoutMs,
    greetingTimeout: config.mail.sendTimeoutMs,
    socketTimeout: config.mail.sendTimeoutMs,
    // Una sola conexion reutilizada y con freno: el panel manda de a poco, y
    // abrir una conexion por correo es lo que hace que un proveedor empiece a
    // contestar 421.
    pool: true,
    maxConnections: 1,
    maxMessages: 50,
    rateDelta: 1000,
    rateLimit: 5
  })

  return transporterCache
}

/** La llama el PUT de ajustes si algun dia la config deja de venir solo del .env. */
function reset () {
  if (transporterCache) transporterCache.close()
  transporterCache = null
}

/**
 * Saca CR y LF de un valor que va a un encabezado.
 *
 * nodemailer ya rechaza esto, y aun asi se hace aca: el asunto sale de una
 * PLANTILLA EDITABLE con variables de usuario sustituidas adentro, o sea que el
 * texto no es de confianza en ningun punto del camino. Depender de una sola
 * capa para una inyeccion de encabezados es depender de que la proxima version
 * de la libreria no relaje la comprobacion.
 */
function limpiarEncabezado (valor) {
  return String(valor == null ? '' : valor).replace(/[\r\n]+/g, ' ').trim()
}

function esEmailPlausible (email) {
  const s = String(email || '')
  return s.length <= 254 && /^[^\s@,;:<>"]+@[^\s@,;:<>"]+\.[^\s@,;:<>"]+$/.test(s)
}

/**
 * Manda UN correo, ahora, esperando el resultado.
 *
 * Solo la llaman `mailQueue.drainOnce` y el boton de prueba.
 */
async function sendNow ({ to, subject, html, text, replyTo }) {
  assertConfigured()

  const destino = limpiarEncabezado(to)
  if (!esEmailPlausible(destino)) {
    throw ApiError.badRequest(`La dirección de correo "${to}" no es válida`)
  }

  const info = await transporter().sendMail({
    from: config.mail.from,
    to: destino,
    replyTo: replyTo ? limpiarEncabezado(replyTo) : (config.mail.replyTo || undefined),
    subject: limpiarEncabezado(subject).slice(0, 255),
    text,
    html
  })

  return {
    messageId: info.messageId,
    accepted: info.accepted || [],
    rejected: info.rejected || [],
    response: info.response
  }
}

/** Handshake contra el servidor, sin mandar nada. Para el boton de prueba. */
async function verifyConnection () {
  assertConfigured()
  return transporter().verify()
}

/**
 * Diagnostico para la pantalla de ajustes. NUNCA incluye la contraseña.
 *
 * Existe porque sin esto "no anda" no distingue entre tres cosas muy distintas:
 * que falte `SMTP_HOST`, que el proceso no haya releido el .env despues de
 * editarlo, o que el servidor este rechazando las credenciales. Cada una se
 * arregla en un lugar diferente.
 */
function describe () {
  const user = config.mail.user
  return {
    configured: isConfigured(),
    host: config.mail.host,
    port: config.mail.port,
    secure: config.mail.secure,
    user_masked: user ? `${user.slice(0, 2)}***${user.includes('@') ? user.slice(user.indexOf('@')) : ''}` : null,
    has_password: Boolean(config.mail.password),
    tls_reject_unauthorized: config.mail.tlsRejectUnauthorized,
    from: config.mail.from,
    reply_to: config.mail.replyTo,
    panel_public_url: config.mail.panelPublicUrl
  }
}

module.exports = {
  isConfigured,
  assertConfigured,
  sendNow,
  verifyConnection,
  describe,
  limpiarEncabezado,
  esEmailPlausible,
  reset
}
