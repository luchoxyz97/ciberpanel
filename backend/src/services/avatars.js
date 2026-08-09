'use strict'

const crypto = require('node:crypto')
const db = require('../db/knex')
const { ApiError } = require('../utils/errors')

/**
 * Fotos de perfil.
 *
 * ------------------------------------------------------------------------
 * LA IMAGEN LLEGA COMO data-URL DENTRO DEL JSON, NO COMO multipart
 * ------------------------------------------------------------------------
 *
 * El navegador la redimensiona a 256x256 antes de mandarla, asi que pesa 15-25
 * KB (~30 KB en base64): un 3 % del limite de 1 MB que ya tiene
 * `express.json()`. Con eso entra sin tocar NADA de lo que hoy funciona:
 *
 *   - `api/client.ts` sigue siendo JSON-only, con su reintento 401 -> refresh
 *     que una segunda ruta de fetch tendria que duplicar;
 *   - `app.js` no necesita un segundo parser ni multer;
 *   - **y sobre todo**, no hay que tocar `client_max_body_size` en un vhost de
 *     nginx que vive FUERA del repo: la proxima reinstalacion lo perderia y el
 *     sintoma seria un 413 con una pagina HTML de nginx, que el cliente no sabe
 *     leer y muestra como "UNKNOWN".
 *
 * ------------------------------------------------------------------------
 * NO SE CONFIA EN EL MIME QUE DECLARA EL CLIENTE
 * ------------------------------------------------------------------------
 *
 * El `mime_type` del cuerpo lo elige quien sube. Si se guardara tal cual y se
 * devolviera como `Content-Type`, alguien podria subir HTML diciendo que es
 * `image/png` y conseguir que el servidor se lo sirva como documento. Por eso se
 * miran los BYTES MAGICOS y se guarda lo que dicen ellos.
 *
 * SVG queda afuera aunque sea una imagen: se sirve desde el origen de la API y
 * un SVG abierto directo EJECUTA el script que lleve adentro.
 */

const MAX_BYTES = 200 * 1024
const MIN_BYTES = 100

/** Firmas de archivo. Cada una es el prefijo real del formato. */
const FIRMAS = [
  { mime: 'image/jpeg', test: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  { mime: 'image/png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) },
  // WebP es un contenedor RIFF: 'RIFF' + 4 bytes de tamaño + 'WEBP'.
  { mime: 'image/webp', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' }
]

const RE_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/

/**
 * Valida una data-URL y devuelve `{ mime, buffer }` con el mime **sniffeado**.
 * Funcion pura: no toca la base, asi que se puede testear sin ella.
 */
function parseDataUrl (dataUrl) {
  const m = RE_DATA_URL.exec(String(dataUrl || '').trim())
  if (!m) {
    throw ApiError.badRequest('La imagen tiene que venir como data-URL de PNG, JPEG o WebP en base64')
  }

  const declarado = m[1]
  const buffer = Buffer.from(m[2], 'base64')

  if (buffer.length < MIN_BYTES) throw ApiError.badRequest('La imagen está vacía o corrupta')
  if (buffer.length > MAX_BYTES) {
    throw ApiError.badRequest(`La imagen pesa ${Math.round(buffer.length / 1024)} KB y el máximo es ${MAX_BYTES / 1024} KB`)
  }

  const firma = FIRMAS.find((f) => f.test(buffer))
  if (!firma) throw ApiError.badRequest('El archivo no es una imagen PNG, JPEG ni WebP')

  // El declarado tiene que coincidir con el real. No es paranoia: es lo unico
  // que impide que un archivo se sirva despues con un Content-Type que no le
  // corresponde.
  if (firma.mime !== declarado) {
    throw ApiError.badRequest(`El archivo dice ser ${declarado} pero en realidad es ${firma.mime}`)
  }

  return { mime: firma.mime, buffer }
}

/** 128 bits: no se enumera, y se renueva en cada subida. */
function nuevaClave () {
  return crypto.randomBytes(16).toString('hex')
}

/**
 * Guarda la foto y devuelve la clave nueva.
 *
 * La clave CAMBIA en cada subida, y eso es lo que permite servir la imagen con
 * `immutable` y un año de cache: la URL vieja simplemente deja de existir, asi
 * que no hay nada que invalidar. Con una clave fija habria que inventar un
 * parametro de version o bajar el cache, y la foto tardaria en actualizarse.
 */
async function guardar (userId, dataUrl) {
  const { mime, buffer } = parseDataUrl(dataUrl)
  const key = nuevaClave()

  await db.transaction(async (trx) => {
    const existe = await trx('user_avatars').where({ user_id: userId }).first()
    if (existe) {
      await trx('user_avatars').where({ user_id: userId })
        .update({ mime_type: mime, byte_size: buffer.length, data: buffer, updated_at: trx.fn.now() })
    } else {
      await trx('user_avatars').insert({ user_id: userId, mime_type: mime, byte_size: buffer.length, data: buffer })
    }
    await trx('users').where({ id: userId }).update({ avatar_key: key, updated_at: trx.fn.now() })
  })

  return { key, mime, bytes: buffer.length }
}

async function borrar (userId) {
  await db.transaction(async (trx) => {
    await trx('user_avatars').where({ user_id: userId }).del()
    await trx('users').where({ id: userId }).update({ avatar_key: null, updated_at: trx.fn.now() })
  })
}

/** Busca por la clave publica, nunca por el id del usuario. */
async function porClave (key) {
  if (!key || !/^[a-f0-9]{32}$/.test(String(key))) return null
  const user = await db('users').where({ avatar_key: key }).select('id').first()
  if (!user) return null
  return db('user_avatars').where({ user_id: user.id }).first()
}

module.exports = {
  MAX_BYTES,
  MIN_BYTES,
  parseDataUrl,
  nuevaClave,
  guardar,
  borrar,
  porClave
}
