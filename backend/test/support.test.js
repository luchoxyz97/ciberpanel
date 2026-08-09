'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const supportTickets = require('../src/services/supportTickets')
const attachments = require('../src/services/supportAttachments')

// --- Transiciones de estado -------------------------------------------------

test('la tabla de transiciones completa', () => {
  for (const actual of supportTickets.ESTADOS) {
    assert.equal(supportTickets.nextStatus(actual, 'staff'), 'answered', `staff sobre ${actual}`)
    assert.equal(supportTickets.nextStatus(actual, 'user'), 'open', `user sobre ${actual}`)
  }
})

test('responder un ticket cerrado lo reabre', () => {
  assert.equal(supportTickets.nextStatus('closed', 'user'), 'open')
  assert.equal(supportTickets.nextStatus('closed', 'staff'), 'answered')
})

/**
 * Si el usuario pudiera producir `answered`, se sacaria su propio ticket de la
 * cola del equipo escribiendo cualquier cosa, y nadie lo volveria a mirar.
 */
test('el usuario NUNCA produce answered', () => {
  for (const actual of supportTickets.ESTADOS) {
    assert.notEqual(supportTickets.nextStatus(actual, 'user'), 'answered')
  }
})

// --- Adjuntos ---------------------------------------------------------------

function dataUrl (mime, bytes, relleno = 400) {
  return `data:${mime};base64,${Buffer.concat([Buffer.from(bytes), Buffer.alloc(relleno, 0x42)]).toString('base64')}`
}

const JPEG = [0xFF, 0xD8, 0xFF, 0xE0]
const PNG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
const WEBP = [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]

test('acepta los tres formatos y calcula el sha256', () => {
  const a = attachments.parseDataUrl(dataUrl('image/png', PNG), 'captura.png')
  assert.equal(a.mime, 'image/png')
  assert.match(a.sha256, /^[a-f0-9]{64}$/)
  assert.equal(attachments.parseDataUrl(dataUrl('image/jpeg', JPEG)).mime, 'image/jpeg')
  assert.equal(attachments.parseDataUrl(dataUrl('image/webp', WEBP)).mime, 'image/webp')
})

test('el mime declarado tiene que coincidir con los bytes reales', () => {
  const html = Buffer.from('<html><script>alert(1)</script></html>' + 'x'.repeat(400))
  // Se comprueba la CLAVE y no el texto: el mensaje se renderiza en
  // `errorHandler` segun el idioma del pedido, asi que un test contra el texto
  // se rompe cada vez que alguien mejora una redaccion.
  assert.throws(
    () => attachments.parseDataUrl(`data:image/png;base64,${html.toString('base64')}`),
    (err) => err.status === 400 && err.messageKey === 'errors.support.notAnImage'
  )
  assert.throws(
    () => attachments.parseDataUrl(dataUrl('image/png', JPEG)),
    (err) => {
      assert.equal(err.messageKey, 'errors.support.mimeMismatch')
      // Los parametros son los que arman la frase final en cualquier idioma.
      assert.deepEqual(err.params, { declarado: 'image/png', real: 'image/jpeg' })
      return true
    }
  )
})

test('el nombre del archivo se sanea', () => {
  assert.equal(attachments.limpiarNombre('../../etc/passwd', 'png'), '._._etc_passwd')
  assert.equal(attachments.limpiarNombre('foto\r\nBcc: x@y.com', 'png'), 'fotoBcc: x@y.com', 'sin saltos de linea')
  assert.equal(attachments.limpiarNombre('', 'webp'), 'captura.webp', 'vacio cae a un nombre por defecto')
  assert.equal(attachments.limpiarNombre(null, 'jpg'), 'captura.jpg')
  assert.ok(attachments.limpiarNombre('a'.repeat(500), 'png').length <= 160)
})

test('la tanda se acota por cantidad y por peso total, antes de decodificar', () => {
  const uno = { data_url: dataUrl('image/png', PNG) }

  assert.equal(attachments.parseTanda([]).length, 0)
  assert.equal(attachments.parseTanda(undefined).length, 0)
  assert.equal(attachments.parseTanda([uno, uno]).length, 2)

  assert.throws(
    () => attachments.parseTanda([uno, uno, uno, uno]),
    (err) => err.status === 400 && err.messageKey === 'errors.support.tooManyAttachments' && err.params.max === 3
  )

  // El presupuesto TOTAL se mira antes que el contenido de cada uno: tres que
  // sumados se pasan tienen que rebotar por el total, sin llegar a decodificar
  // ni el primero. Si el orden fuera al reves, un cuerpo enorme ya habria
  // costado la memoria que el limite quiere evitar.
  const chars = Math.ceil(attachments.MAX_TOTAL_CHARS / 3) + 1000
  const grande = { data_url: `data:image/png;base64,${'A'.repeat(chars)}` }
  assert.ok(chars < attachments.MAX_DATA_URL_CHARS, 'cada uno entra por separado')
  assert.throws(
    () => attachments.parseTanda([grande, grande, grande]),
    (err) => err.status === 400 && err.messageKey === 'errors.support.attachmentsTooHeavy'
  )
})

/**
 * El tope de la tanda tiene que ser MENOR que la suma de los individuales.
 *
 * Si fueran iguales, tres adjuntos que pasan el chequeo de a uno sumarian
 * exactamente el total permitido y el chequeo de la tanda no se alcanzaria
 * nunca: codigo muerto que aparenta proteger algo. Este test es el que lo
 * detecto.
 */
test('el presupuesto de la tanda es alcanzable', () => {
  assert.ok(
    attachments.MAX_TOTAL_CHARS < attachments.MAX_ADJUNTOS * attachments.MAX_DATA_URL_CHARS,
    'el tope total tiene que poder activarse con adjuntos individualmente validos'
  )
})

test('mimeParaServir no deja pasar nada fuera de la lista', () => {
  assert.equal(attachments.mimeParaServir('image/png'), 'image/png')
  assert.equal(attachments.mimeParaServir('image/jpeg'), 'image/jpeg')
  assert.equal(attachments.mimeParaServir('image/webp'), 'image/webp')
  // Aunque una fila quedara con otro valor por una carga manual o una migracion,
  // no se le entrega al navegador como algo que pueda interpretar.
  assert.equal(attachments.mimeParaServir('text/html'), 'application/octet-stream')
  assert.equal(attachments.mimeParaServir('image/svg+xml'), 'application/octet-stream')
  assert.equal(attachments.mimeParaServir(null), 'application/octet-stream')
})
