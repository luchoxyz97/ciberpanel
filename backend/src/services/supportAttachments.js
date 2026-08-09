'use strict'

const crypto = require('node:crypto')
const { ApiError } = require('../utils/errors')

/**
 * Adjuntos de los tickets: capturas de pantalla, en la practica.
 *
 * Mismo criterio que las fotos de perfil y por los mismos motivos: el navegador
 * comprime antes de mandar y la imagen viaja como data-URL dentro del JSON, asi
 * que no hay que agregar multipart ni tocar `client_max_body_size` en un vhost
 * de nginx que vive fuera del repo.
 *
 * ------------------------------------------------------------------------
 * EL PRESUPUESTO DE BYTES SE VALIDA ANTES DE DECODIFICAR
 * ------------------------------------------------------------------------
 *
 * Tres adjuntos de 300.000 caracteres son 900 KB de base64, y el cuerpo entero
 * tiene que entrar en 1 MB **en dos lugares**: `express.json()` y nginx. Si se
 * decodificara primero para medir, un cuerpo enorme ya habria costado la
 * memoria que se queria evitar.
 *
 * Y el frontend comprueba el total ANTES de mandar, porque si el que corta es
 * nginx la respuesta es una pagina HTML: `apiRequest` hace
 * `res.json().catch(() => ({}))` y el usuario termina viendo "UNKNOWN", que no
 * dice nada.
 *
 * ------------------------------------------------------------------------
 * EL MIME SE SNIFFEA, NO SE CREE
 * ------------------------------------------------------------------------
 *
 * Lo declara quien sube. Guardarlo tal cual y devolverlo despues como
 * `Content-Type` permitiria que un archivo HTML disfrazado de `image/png` se
 * sirva como documento. Se guarda lo que dicen los bytes.
 */

const MAX_ADJUNTOS = 3
const MAX_DATA_URL_CHARS = 300_000
/**
 * El tope de la TANDA, y es deliberadamente **menor** que `MAX_ADJUNTOS ×
 * MAX_DATA_URL_CHARS`.
 *
 * Si fuera igual (900.000), este limite no se alcanzaria nunca: tres adjuntos
 * que pasan el chequeo individual sumarian exactamente el total permitido, y el
 * chequeo de la tanda seria codigo muerto que aparenta proteger algo.
 *
 * 700.000 caracteres son ~525 KB de binario; con el cuerpo del mensaje (hasta
 * 20.000) y el resto del JSON queda alrededor de 730 KB, que entra con margen en
 * el limite de 1 MB que tienen `express.json()` **y** nginx. El margen importa:
 * si el que corta es nginx, la respuesta es HTML y el cliente la muestra como
 * "UNKNOWN".
 */
const MAX_TOTAL_CHARS = 700_000
const MAX_BYTES = 512 * 1024

const FIRMAS = [
  { mime: 'image/jpeg', ext: 'jpg', test: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  { mime: 'image/png', ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])) },
  { mime: 'image/webp', ext: 'webp', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' }
]

const RE_DATA_URL = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/

/**
 * Limpia un nombre de archivo.
 *
 * Estos nombres NUNCA tocan el filesystem -- el contenido va a un blob-- pero se
 * sanean igual: viajan de vuelta en el JSON y en un `Content-Disposition`, y un
 * salto de linea ahi adentro es una inyeccion de encabezados.
 */
function limpiarNombre (nombre, ext) {
  const base = String(nombre || '')
    .replace(/[\\/]/g, '_')
    .replace(/[\x00-\x1F\x7F]/g, '')
    .replace(/\.\.+/g, '.')
    .trim()
    .slice(0, 160)
  return base || `captura.${ext}`
}

/**
 * Valida UNA data-URL. Funcion pura: se testea sin base de datos.
 * Devuelve `{ mime, buffer, sha256, filename }`.
 */
function parseDataUrl (dataUrl, filename) {
  const texto = String(dataUrl || '').trim()
  if (texto.length > MAX_DATA_URL_CHARS) {
    throw ApiError.badRequest(`Cada imagen puede pesar hasta ${Math.round(MAX_DATA_URL_CHARS * 0.75 / 1024)} KB`)
  }

  const m = RE_DATA_URL.exec(texto)
  if (!m) throw ApiError.badRequest('Los adjuntos tienen que ser imágenes PNG, JPEG o WebP')

  const declarado = m[1]
  const buffer = Buffer.from(m[2], 'base64')
  if (!buffer.length) throw ApiError.badRequest('El adjunto está vacío')
  if (buffer.length > MAX_BYTES) {
    throw ApiError.badRequest(`El adjunto pesa ${Math.round(buffer.length / 1024)} KB y el máximo es ${MAX_BYTES / 1024} KB`)
  }

  const firma = FIRMAS.find((f) => f.test(buffer))
  if (!firma) throw ApiError.badRequest('El adjunto no es una imagen PNG, JPEG ni WebP')
  if (firma.mime !== declarado) {
    throw ApiError.badRequest(`Un adjunto dice ser ${declarado} pero en realidad es ${firma.mime}`)
  }

  return {
    mime: firma.mime,
    buffer,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    filename: limpiarNombre(filename, firma.ext)
  }
}

/**
 * Valida la tanda completa: cantidad y presupuesto total, ANTES de decodificar
 * ninguna. Devuelve los adjuntos listos para insertar.
 */
function parseTanda (adjuntos = []) {
  if (!Array.isArray(adjuntos) || !adjuntos.length) return []

  if (adjuntos.length > MAX_ADJUNTOS) {
    throw ApiError.badRequest(`Se pueden adjuntar hasta ${MAX_ADJUNTOS} imágenes por mensaje`)
  }

  const total = adjuntos.reduce((suma, a) => suma + String(a?.data_url || '').length, 0)
  if (total > MAX_TOTAL_CHARS) {
    throw ApiError.badRequest('Los adjuntos juntos son demasiado grandes: probá con menos, o con imágenes más chicas')
  }

  return adjuntos.map((a) => parseDataUrl(a?.data_url, a?.filename))
}

/**
 * Los tres unicos `Content-Type` que este endpoint puede devolver.
 *
 * Se compara contra esta lista al SERVIR y no solo al guardar: si algun dia una
 * fila quedara con otro valor -- una migracion, una carga manual-- no se lo
 * entrega al navegador.
 */
const MIMES_SERVIBLES = new Set(['image/png', 'image/jpeg', 'image/webp'])

function mimeParaServir (mime) {
  return MIMES_SERVIBLES.has(mime) ? mime : 'application/octet-stream'
}

module.exports = {
  MAX_ADJUNTOS,
  MAX_DATA_URL_CHARS,
  MAX_TOTAL_CHARS,
  MAX_BYTES,
  limpiarNombre,
  parseDataUrl,
  parseTanda,
  mimeParaServir
}
