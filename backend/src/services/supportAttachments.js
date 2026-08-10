'use strict'

const crypto = require('node:crypto')
const { ApiError } = require('../utils/errors')

/**
 * Adjuntos de los tickets: capturas de pantalla y documentos (PDF, Excel, ZIP,
 * RAR).
 *
 * Mismo criterio que las fotos de perfil: el adjunto viaja como data-URL dentro
 * del JSON, asi que no hay que agregar multipart ni un segundo camino de
 * autenticacion en el cliente.
 *
 * ------------------------------------------------------------------------
 * POR QUE UN DOCUMENTO TIENE UN PRESUPUESTO APARTE
 * ------------------------------------------------------------------------
 *
 * Con imagenes solas esto entraba en 1 MB sin despeinarse, porque el navegador
 * las RECOMPRIME antes de mandarlas (`resizeImage.ts`): una captura de 4 MB
 * llega convertida en 200 KB de WebP.
 *
 * Un PDF, un XLSX o un ZIP no tienen esa salida -- ya vienen comprimidos y no se
 * pueden recodificar sin romperlos--, asi que el limite que servia para las
 * imagenes los dejaba a todos afuera. De ahi los dos presupuestos: la imagen
 * sigue midiendose con la vara vieja, y el documento tiene la suya.
 *
 * ------------------------------------------------------------------------
 * EL PRESUPUESTO DE BYTES SE VALIDA ANTES DE DECODIFICAR
 * ------------------------------------------------------------------------
 *
 * Si se decodificara primero para medir, un cuerpo enorme ya habria costado la
 * memoria que se queria evitar. Por eso se mide el LARGO DEL TEXTO de la
 * data-URL, que se conoce sin tocar los bytes.
 *
 * El cuerpo entero tiene que entrar **en dos lugares**: `express.json()` -- que
 * en estas dos rutas se monta con un limite mas alto que el del resto de la API,
 * ver `routes/support.js`-- y `client_max_body_size` de nginx. Y el frontend
 * comprueba el total ANTES de mandar, porque si el que corta es nginx la
 * respuesta es una pagina HTML: `apiRequest` hace `res.json().catch(() => ({}))`
 * y el usuario termina viendo "UNKNOWN", que no dice nada.
 *
 * ------------------------------------------------------------------------
 * EL MIME SE SNIFFEA, NO SE CREE
 * ------------------------------------------------------------------------
 *
 * Lo declara quien sube. Guardarlo tal cual y devolverlo despues como
 * `Content-Type` permitiria que un archivo HTML disfrazado de `image/png` se
 * sirva como documento. Se guarda lo que dicen los bytes.
 *
 * **La excepcion, y es una sola: la familia ZIP.** Un `.xlsx` ES un zip -- lo
 * dice el estandar, no es una casualidad-- asi que los dos empiezan con `PK\x03\x04`
 * y NINGUN sniffeo de cabecera los distingue. Distinguirlos de verdad seria
 * abrir el contenedor y buscar `xl/workbook.xml` adentro, que es descomprimir
 * entrada por entrada un archivo que subio un desconocido: mucha mas superficie
 * de ataque que la que se estaria cerrando.
 *
 * La solucion es acotar el dano en vez de confiar: los bytes deciden la
 * FAMILIA -- y de ahi no se sale-- y la extension del nombre solo elige entre los
 * mimes de esa misma familia. Lo peor que consigue un cliente mentiroso es que
 * su zip figure como xlsx, y como ninguno de los dos se sirve `inline`, eso no
 * habilita nada.
 */

const MAX_ADJUNTOS = 3

/**
 * Cuanto puede pesar cada archivo, ya decodificado.
 *
 * La imagen conserva su limite de siempre: el navegador la recomprime y 512 KB
 * es holgado para una captura de pantalla de 1600 px.
 */
const MAX_BYTES_IMAGEN = 512 * 1024
const MAX_BYTES_DOC = 5 * 1024 * 1024

/**
 * Lo mismo pero medido en caracteres de la data-URL, que es lo unico que se
 * puede mirar sin decodificar.
 *
 * base64 infla 4/3, asi que 5 MB de binario son 6.990.508 caracteres; los
 * 7.000.000 dejan lugar para el prefijo `data:<mime>;base64,`, que en el mime
 * mas largo de la lista (el de xlsx) son 78 caracteres.
 */
const MAX_DATA_URL_CHARS_IMAGEN = 700_000
const MAX_DATA_URL_CHARS_DOC = 7_000_000

/**
 * El tope de la TANDA, y es deliberadamente **menor** que `MAX_ADJUNTOS x` el
 * maximo por archivo.
 *
 * Si fuera igual, este limite no se alcanzaria nunca: tres adjuntos que pasan el
 * chequeo individual sumarian exactamente el total permitido, y el chequeo de la
 * tanda seria codigo muerto que aparenta proteger algo.
 *
 * 7.400.000 caracteres alcanzan para UN documento de 5 MB mas un par de
 * capturas. Con el cuerpo del mensaje (hasta 20.000) y el resto del JSON queda
 * en ~7,45 MB, que entra con margen en los 8 MB configurados en `express.json()`
 * para estas rutas y en `client_max_body_size`. El margen importa: si el que
 * corta es nginx, la respuesta es HTML y el cliente la muestra como "UNKNOWN".
 */
const MAX_TOTAL_CHARS = 7_400_000

/** Mimes de la familia ZIP, elegidos por extension. Ver el encabezado. */
const ZIP_POR_EXT = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip'
}
const ZIP_POR_DEFECTO = 'application/zip'

const RAR_V4 = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00])
const RAR_V5 = Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00])
const OLE = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])
const PNG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

/**
 * Firmas por bytes. El orden importa solo dentro de una misma familia; entre
 * familias las firmas son disjuntas.
 *
 * `familia: 'zip'` no fija el mime: lo resuelve `mimeDeZip` con la extension.
 */
const FIRMAS = [
  { mime: 'image/jpeg', ext: 'jpg', categoria: 'imagen', test: (b) => b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF },
  { mime: 'image/png', ext: 'png', categoria: 'imagen', test: (b) => b.subarray(0, 8).equals(PNG) },
  { mime: 'image/webp', ext: 'webp', categoria: 'imagen', test: (b) => b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP' },
  { mime: 'application/pdf', ext: 'pdf', categoria: 'documento', test: (b) => b.subarray(0, 5).toString('ascii') === '%PDF-' },
  // El `.xls` viejo (y todo Office anterior a 2007) es un contenedor OLE2.
  { mime: 'application/vnd.ms-excel', ext: 'xls', categoria: 'documento', test: (b) => b.subarray(0, 8).equals(OLE) },
  { mime: 'application/vnd.rar', ext: 'rar', categoria: 'documento', test: (b) => b.subarray(0, 8).equals(RAR_V5) || b.subarray(0, 7).equals(RAR_V4) },
  // `PK\x03\x04` es un zip con contenido; `\x05\x06` uno vacio y `\x07\x08` uno
  // partido en volumenes. Los tres son zips validos y el navegador los manda igual.
  {
    familia: 'zip',
    ext: 'zip',
    categoria: 'documento',
    test: (b) => b[0] === 0x50 && b[1] === 0x4B &&
      ((b[2] === 0x03 && b[3] === 0x04) || (b[2] === 0x05 && b[3] === 0x06) || (b[2] === 0x07 && b[3] === 0x08))
  }
]

/** Todos los mimes que este endpoint acepta declarados. */
const MIMES_ACEPTADOS = new Set([
  ...FIRMAS.filter((f) => f.mime).map((f) => f.mime),
  ...Object.values(ZIP_POR_EXT)
])

/** Las extensiones que se le ofrecen al usuario, para los mensajes de error. */
const EXTENSIONES = ['png', 'jpg', 'webp', 'pdf', 'xls', 'xlsx', 'zip', 'rar']

function categoriaDeMime (mime) {
  const firma = FIRMAS.find((f) => f.mime === mime)
  if (firma) return firma.categoria
  return Object.values(ZIP_POR_EXT).includes(mime) ? 'documento' : null
}

/** La extension del nombre, en minuscula y sin el punto. */
function extensionDe (filename) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(filename || '').trim())
  return m ? m[1].toLowerCase() : null
}

/**
 * El mime concreto de un archivo cuyos bytes dicen "zip".
 *
 * Solo puede devolver mimes de la familia zip: la extension elige DENTRO de lo
 * que los bytes ya decidieron, nunca contra eso.
 */
function mimeDeZip (filename, declarado) {
  const porExtension = ZIP_POR_EXT[extensionDe(filename)]
  if (porExtension) return porExtension
  // Sin extension util, se respeta lo declarado siempre que siga siendo un zip.
  if (Object.values(ZIP_POR_EXT).includes(declarado)) return declarado
  return ZIP_POR_DEFECTO
}

// El mime se valida contra `MIMES_ACEPTADOS`, no con un alternado escrito a mano:
// la lista sale de las firmas, asi que agregar un formato es tocar un solo lugar.
const RE_DATA_URL = /^data:([a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]{0,126}\/[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]{0,126});base64,([A-Za-z0-9+/]+={0,2})$/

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
  return base || `adjunto.${ext}`
}

/**
 * El presupuesto que le toca a un adjunto segun lo que DICE ser.
 *
 * Se elige con el mime declarado porque hay que decidir antes de decodificar, y
 * ahi todavia no se sabe que es en realidad. No abre un agujero: mentir hacia
 * "imagen" solo consigue un limite mas chico, y mentir hacia "documento" para
 * subir una imagen grande termina rebotando igual cuando la firma no coincide
 * con lo declarado. El techo real de la tanda lo pone `MAX_TOTAL_CHARS`.
 */
function presupuesto (categoria) {
  return categoria === 'documento'
    ? { chars: MAX_DATA_URL_CHARS_DOC, bytes: MAX_BYTES_DOC }
    : { chars: MAX_DATA_URL_CHARS_IMAGEN, bytes: MAX_BYTES_IMAGEN }
}

/**
 * Valida UNA data-URL. Funcion pura: se testea sin base de datos.
 * Devuelve `{ mime, buffer, sha256, filename, categoria }`.
 */
function parseDataUrl (dataUrl, filename) {
  const texto = String(dataUrl || '').trim()

  // El largo se mira ANTES que nada, incluso antes de saber que mime declara:
  // con el tope mas grande de todos alcanza para descartar lo desmedido sin
  // haber tocado un byte.
  if (texto.length > MAX_DATA_URL_CHARS_DOC) {
    throw ApiError.badRequestKey('errors.support.attachmentTooHeavy', { max: Math.round(MAX_BYTES_DOC / 1024 / 1024) })
  }

  const m = RE_DATA_URL.exec(texto)
  if (!m) throw ApiError.badRequestKey('errors.support.tipoNoPermitido', { tipos: EXTENSIONES.join(', ') })

  const declarado = m[1]
  if (!MIMES_ACEPTADOS.has(declarado)) {
    throw ApiError.badRequestKey('errors.support.tipoNoPermitido', { tipos: EXTENSIONES.join(', ') })
  }

  const categoria = categoriaDeMime(declarado)
  const tope = presupuesto(categoria)
  if (texto.length > tope.chars) {
    throw ApiError.badRequestKey('errors.support.attachmentTooHeavy', { max: Math.round(tope.bytes / 1024 / 1024) })
  }

  const buffer = Buffer.from(m[2], 'base64')
  if (!buffer.length) throw ApiError.badRequestKey('errors.support.attachmentEmpty')
  if (buffer.length > tope.bytes) {
    throw ApiError.badRequestKey('errors.support.attachmentTooHeavy', { max: Math.round(tope.bytes / 1024 / 1024) })
  }

  const firma = FIRMAS.find((f) => f.test(buffer))
  if (!firma) throw ApiError.badRequestKey('errors.support.tipoNoPermitido', { tipos: EXTENSIONES.join(', ') })

  // Los bytes mandan. En la familia zip eligen la familia y la extension elige
  // adentro; en el resto, el mime sale entero de la firma.
  const real = firma.familia === 'zip' ? mimeDeZip(filename, declarado) : firma.mime

  // Que lo declarado coincida con lo real sigue siendo obligatorio: es lo que
  // impide que un HTML disfrazado de PNG se guarde con el mime de una imagen.
  if (real !== declarado) {
    throw ApiError.badRequestKey('errors.support.mimeMismatch', { declarado, real })
  }

  return {
    mime: real,
    categoria: firma.categoria,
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
    throw ApiError.badRequestKey('errors.support.tooManyAttachments', { max: MAX_ADJUNTOS })
  }

  const total = adjuntos.reduce((suma, a) => suma + String(a?.data_url || '').length, 0)
  if (total > MAX_TOTAL_CHARS) {
    throw ApiError.badRequestKey('errors.support.attachmentsTooHeavy')
  }

  return adjuntos.map((a) => parseDataUrl(a?.data_url, a?.filename))
}

/**
 * Los unicos `Content-Type` que este endpoint puede devolver.
 *
 * Se compara contra esta lista al SERVIR y no solo al guardar: si algun dia una
 * fila quedara con otro valor -- una migracion, una carga manual-- no se lo
 * entrega al navegador.
 *
 * Sumar los mimes de documento es seguro porque la ruta que sirve ya manda,
 * SIEMPRE y sin excepciones, `Content-Disposition: attachment`,
 * `X-Content-Type-Options: nosniff` y `Content-Security-Policy: default-src
 * 'none'; sandbox`. Con eso, ninguno de estos tipos se abre dentro del panel: se
 * descargan. Los que quedan afuera -- `text/html`, `image/svg+xml`-- siguen
 * cayendo en `application/octet-stream`.
 */
const MIMES_SERVIBLES = new Set(MIMES_ACEPTADOS)

function mimeParaServir (mime) {
  return MIMES_SERVIBLES.has(mime) ? mime : 'application/octet-stream'
}

module.exports = {
  MAX_ADJUNTOS,
  MAX_DATA_URL_CHARS_IMAGEN,
  MAX_DATA_URL_CHARS_DOC,
  MAX_TOTAL_CHARS,
  MAX_BYTES_IMAGEN,
  MAX_BYTES_DOC,
  MIMES_ACEPTADOS,
  EXTENSIONES,
  extensionDe,
  limpiarNombre,
  parseDataUrl,
  parseTanda,
  mimeParaServir
}
