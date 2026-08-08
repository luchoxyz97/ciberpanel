'use strict'

const crypto = require('node:crypto')
const db = require('../db/knex')
const config = require('../config')
const { ApiError } = require('../utils/errors')

/**
 * Tokens de un solo uso que viajan por correo: verificacion de la cuenta y
 * recuperacion de contraseña.
 *
 * ------------------------------------------------------------------------
 * EL TOKEN LO GENERA NODE; LA BASE MANDA SOBRE SU VALIDEZ
 * ------------------------------------------------------------------------
 *
 * `crypto.randomBytes(32)` en base64url (43 caracteres, 256 bits de entropia), y
 * en la tabla queda solo su **sha256**, igual que `refresh_tokens.token_hash`:
 * un volcado de la base no permite hacerse pasar por nadie.
 *
 * Lo que NO hay que hacer, aunque "generarlo desde la base" suene a eso:
 * `RAND()` no es un CSPRNG (esta sembrado por conexion y es predecible) y el
 * `UUID()` de MariaDB es v1, o sea que lleva la MAC del host y una marca de
 * tiempo -- dos tokens emitidos con segundos de diferencia difieren en poquisimos
 * bits. Un token de reset predecible es una toma de cuenta.
 *
 * Lo que SI decide la base es la validez: `expires_at` se escribe con
 * `NOW() + INTERVAL` y se compara DENTRO de la consulta. Mezclar el reloj de
 * Node con las columnas de MariaDB da 3 horas de diferencia en este host, y ese
 * error ya se pago dos veces en este proyecto.
 *
 * `services/tokens.js` hace lo contrario (escribe y compara desde JS). No es un
 * error suyo -- es autoconsistente-- pero NO es el patron a copiar, y tampoco hay
 * que "arreglarlo" de paso: meterle una comparacion en SQL contra una columna
 * escrita desde JS es justo lo que introduce el desfasaje.
 */

const PURPOSES = { VERIFY: 'email_verify', RESET: 'password_reset' }

function sha256 (valor) {
  return crypto.createHash('sha256').update(valor).digest('hex')
}

function generarToken () {
  return crypto.randomBytes(32).toString('base64url')
}

/** Cuanto vive cada tipo, en minutos. */
function minutosDeVida (purpose) {
  return purpose === PURPOSES.RESET
    ? config.auth.resetTtlMinutes
    : config.auth.verifyTtlHours * 60
}

/**
 * Cuantos tokens de ese proposito pidio la cuenta en la ultima hora.
 *
 * El rate limit por IP de `app.js` no alcanza: no frena a quien rota direcciones
 * para inundar el buzon de una victima con correos de "recuperá tu contraseña".
 * Este limite es POR CUENTA y lo cuenta la base.
 */
async function pedidosRecientes (userId, purpose, trx = db) {
  const { n } = await trx('auth_tokens')
    .where({ user_id: userId, purpose })
    .where('created_at', '>', trx.raw('NOW() - INTERVAL 1 HOUR'))
    .count({ n: '*' })
    .first()
  return Number(n)
}

/**
 * Emite un token. Devuelve `{ token, expiresAt }` o `null` si la cuenta ya pidio
 * demasiados.
 *
 * Devuelve `null` en vez de lanzar a proposito: quien llama tiene que poder
 * seguir con la MISMA respuesta generica de siempre. Un 429 solo cuando el tope
 * se alcanza reintroduciria la enumeracion de cuentas por la puerta de atras --
 * la diferencia de respuesta delataria que la cuenta existe.
 */
async function issue (userId, purpose, { sourceIp = null } = {}, trx = db) {
  if (await pedidosRecientes(userId, purpose, trx) >= config.auth.maxTokensPerHour) {
    console.warn(`[auth] el usuario ${userId} alcanzo el tope de tokens ${purpose} por hora`)
    return null
  }

  // Emitir uno nuevo mata los anteriores del mismo proposito: asi cada cuenta
  // tiene a lo sumo un enlace vivo por tipo, y el que llego primero al buzon
  // deja de servir cuando se pide otro. Sin esto, tres pedidos dejan tres
  // enlaces validos y el usuario puede usar el mas viejo sin saberlo.
  await trx('auth_tokens')
    .where({ user_id: userId, purpose })
    .whereNull('used_at')
    .update({ used_at: trx.fn.now() })

  const token = generarToken()
  const minutos = minutosDeVida(purpose)

  await trx('auth_tokens').insert({
    user_id: userId,
    purpose,
    token_hash: sha256(token),
    expires_at: trx.raw('NOW() + INTERVAL ? MINUTE', [minutos]),
    requested_ip: sourceIp
  })

  return { token, expiresInMinutes: minutos }
}

/**
 * Consume un token y ejecuta `efecto` en la MISMA transaccion.
 *
 * El `forUpdate()` no es decorativo: dos clics simultaneos en el enlace del
 * correo son un caso real -- el cliente de correo que precarga el enlace mas la
 * persona que hace clic-- y sin el bloqueo los dos verian la fila sin usar y el
 * efecto correria dos veces. Con un canje promocional de por medio, eso es
 * acreditar el saldo dos veces.
 *
 * `efecto` recibe `(userId, trx)` y su valor se devuelve al llamador.
 */
async function consume (token, purpose, efecto, trx = null) {
  const correr = async (t) => {
    const fila = await t('auth_tokens')
      .where({ token_hash: sha256(String(token || '')), purpose })
      .whereNull('used_at')
      .where('expires_at', '>', t.fn.now())
      .forUpdate()
      .first()

    if (!fila) {
      throw ApiError.badRequest('El enlace no es válido, ya se usó o venció. Pedí uno nuevo.')
    }

    await t('auth_tokens').where({ id: fila.id }).update({ used_at: t.fn.now() })
    return efecto(fila.user_id, t)
  }

  return trx ? correr(trx) : db.transaction(correr)
}

/**
 * Poda. Calcada de `tokens.pruneExpired`, incluida la gracia: se conservan unos
 * dias para que un "el enlace no anda" se pueda diagnosticar mirando si el token
 * existio y cuando vencio.
 */
async function pruneExpired ({ graceDays = 7 } = {}) {
  return db('auth_tokens')
    .where((q) => q
      .where('expires_at', '<', db.raw('NOW() - INTERVAL ? DAY', [graceDays]))
      .orWhere((s) => s.whereNotNull('used_at').where('used_at', '<', db.raw('NOW() - INTERVAL ? DAY', [graceDays])))
    )
    .del()
}

module.exports = {
  PURPOSES,
  sha256,
  generarToken,
  minutosDeVida,
  pedidosRecientes,
  issue,
  consume,
  pruneExpired
}
