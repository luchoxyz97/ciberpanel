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
const PDF = [...Buffer.from('%PDF-1.7')]
const ZIP = [0x50, 0x4B, 0x03, 0x04]
const ZIP_VACIO = [0x50, 0x4B, 0x05, 0x06]
const RAR4 = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x00]
const RAR5 = [0x52, 0x61, 0x72, 0x21, 0x1A, 0x07, 0x01, 0x00]
const XLS = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]

const MIME_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

test('acepta los tres formatos de imagen y calcula el sha256', () => {
  const a = attachments.parseDataUrl(dataUrl('image/png', PNG), 'captura.png')
  assert.equal(a.mime, 'image/png')
  assert.equal(a.categoria, 'imagen')
  assert.match(a.sha256, /^[a-f0-9]{64}$/)
  assert.equal(attachments.parseDataUrl(dataUrl('image/jpeg', JPEG)).mime, 'image/jpeg')
  assert.equal(attachments.parseDataUrl(dataUrl('image/webp', WEBP)).mime, 'image/webp')
})

// --- Documentos -------------------------------------------------------------

test('acepta PDF, RAR (v4 y v5) y el xls viejo', () => {
  assert.equal(attachments.parseDataUrl(dataUrl('application/pdf', PDF), 'factura.pdf').mime, 'application/pdf')
  assert.equal(attachments.parseDataUrl(dataUrl('application/pdf', PDF), 'factura.pdf').categoria, 'documento')
  assert.equal(attachments.parseDataUrl(dataUrl('application/vnd.rar', RAR4), 'logs.rar').mime, 'application/vnd.rar')
  assert.equal(attachments.parseDataUrl(dataUrl('application/vnd.rar', RAR5), 'logs.rar').mime, 'application/vnd.rar')
  assert.equal(attachments.parseDataUrl(dataUrl('application/vnd.ms-excel', XLS), 'planilla.xls').mime, 'application/vnd.ms-excel')
})

/**
 * El desempate de la familia ZIP.
 *
 * Un `.xlsx` ES un zip, asi que los bytes son identicos y ninguna firma los
 * separa. Los bytes deciden la FAMILIA y la extension elige adentro; el riesgo
 * queda acotado a que un zip figure como xlsx, y ninguno de los dos se sirve
 * `inline`.
 */
test('en la familia zip la extension desempata, y nunca saca de la familia', () => {
  assert.equal(attachments.parseDataUrl(dataUrl(MIME_XLSX, ZIP), 'libro.xlsx').mime, MIME_XLSX)
  assert.equal(attachments.parseDataUrl(dataUrl('application/zip', ZIP), 'backup.zip').mime, 'application/zip')
  assert.equal(attachments.parseDataUrl(dataUrl('application/zip', ZIP_VACIO), 'vacio.zip').mime, 'application/zip')

  // Sin extension reconocible se respeta lo declarado, que ya se valido contra
  // la lista de aceptados y tambien es de la familia zip.
  assert.equal(attachments.parseDataUrl(dataUrl('application/zip', ZIP), 'sin-extension').mime, 'application/zip')
})

/**
 * El limite alto es SOLO para documentos. Si la categoria saliera del contenido
 * y no de lo declarado, bastaria con mandar una imagen enorme diciendo que es un
 * PDF para saltearse el presupuesto de las imagenes.
 */
test('cada categoria tiene su presupuesto', () => {
  const bytesDeMas = attachments.MAX_BYTES_IMAGEN + 1024
  const imagenGrande = `data:image/png;base64,${Buffer.concat([Buffer.from(PNG), Buffer.alloc(bytesDeMas, 0x42)]).toString('base64')}`
  assert.throws(
    () => attachments.parseDataUrl(imagenGrande, 'captura.png'),
    (err) => err.status === 400 && err.messageKey === 'errors.support.attachmentTooHeavy'
  )

  // El mismo tamaño, como documento, entra sin problema.
  const pdfIgualDeGrande = `data:application/pdf;base64,${Buffer.concat([Buffer.from(PDF), Buffer.alloc(bytesDeMas, 0x42)]).toString('base64')}`
  assert.equal(attachments.parseDataUrl(pdfIgualDeGrande, 'manual.pdf').mime, 'application/pdf')

  assert.ok(attachments.MAX_BYTES_DOC > attachments.MAX_BYTES_IMAGEN)
})

test('un tipo que no esta en la lista se rechaza', () => {
  assert.throws(
    () => attachments.parseDataUrl(dataUrl('application/x-msdownload', [0x4D, 0x5A]), 'virus.exe'),
    (err) => err.status === 400 && err.messageKey === 'errors.support.tipoNoPermitido'
  )
  // Un mime aceptado pero con bytes que no son de ningun formato conocido.
  assert.throws(
    () => attachments.parseDataUrl(dataUrl('application/pdf', [0x00, 0x01, 0x02, 0x03]), 'x.pdf'),
    (err) => err.status === 400 && err.messageKey === 'errors.support.tipoNoPermitido'
  )
})

test('el mime declarado tiene que coincidir con los bytes reales', () => {
  const html = Buffer.from('<html><script>alert(1)</script></html>' + 'x'.repeat(400))
  // Se comprueba la CLAVE y no el texto: el mensaje se renderiza en
  // `errorHandler` segun el idioma del pedido, asi que un test contra el texto
  // se rompe cada vez que alguien mejora una redaccion.
  assert.throws(
    () => attachments.parseDataUrl(`data:image/png;base64,${html.toString('base64')}`),
    (err) => err.status === 400 && err.messageKey === 'errors.support.tipoNoPermitido'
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
  // Un ejecutable renombrado a .pdf: la extension no lo salva, los bytes mandan.
  assert.throws(
    () => attachments.parseDataUrl(dataUrl('application/pdf', ZIP), 'informe.pdf'),
    (err) => err.messageKey === 'errors.support.mimeMismatch'
  )
})

test('el nombre del archivo se sanea', () => {
  assert.equal(attachments.limpiarNombre('../../etc/passwd', 'png'), '._._etc_passwd')
  assert.equal(attachments.limpiarNombre('foto\r\nBcc: x@y.com', 'png'), 'fotoBcc: x@y.com', 'sin saltos de linea')
  assert.equal(attachments.limpiarNombre('', 'webp'), 'adjunto.webp', 'vacio cae a un nombre por defecto')
  assert.equal(attachments.limpiarNombre(null, 'pdf'), 'adjunto.pdf')
  assert.ok(attachments.limpiarNombre('a'.repeat(500), 'png').length <= 160)
})

test('la extension se lee en minuscula y solo del final', () => {
  assert.equal(attachments.extensionDe('libro.XLSX'), 'xlsx')
  assert.equal(attachments.extensionDe('a.b.zip'), 'zip')
  assert.equal(attachments.extensionDe('sin-extension'), null)
  assert.equal(attachments.extensionDe(null), null)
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
  const grande = { data_url: `data:application/pdf;base64,${'A'.repeat(chars)}` }
  assert.ok(chars < attachments.MAX_DATA_URL_CHARS_DOC, 'cada uno entra por separado')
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
    attachments.MAX_TOTAL_CHARS < attachments.MAX_ADJUNTOS * attachments.MAX_DATA_URL_CHARS_DOC,
    'el tope total tiene que poder activarse con adjuntos individualmente validos'
  )
})

/**
 * Y ademas tiene que alcanzar para UN documento del tamaño maximo: si el tope de
 * la tanda quedara por debajo, el limite por archivo seria una promesa que el de
 * la tanda no deja cumplir nunca.
 */
test('un documento del tamaño maximo entra en la tanda', () => {
  const charsDeUnDocMaximo = Math.ceil(attachments.MAX_BYTES_DOC / 3) * 4
  assert.ok(attachments.MAX_TOTAL_CHARS > charsDeUnDocMaximo)
  assert.ok(attachments.MAX_DATA_URL_CHARS_DOC > charsDeUnDocMaximo)
})

test('mimeParaServir no deja pasar nada fuera de la lista', () => {
  assert.equal(attachments.mimeParaServir('image/png'), 'image/png')
  assert.equal(attachments.mimeParaServir('application/pdf'), 'application/pdf')
  assert.equal(attachments.mimeParaServir('application/zip'), 'application/zip')
  assert.equal(attachments.mimeParaServir(MIME_XLSX), MIME_XLSX)
  // Aunque una fila quedara con otro valor por una carga manual o una migracion,
  // no se le entrega al navegador como algo que pueda interpretar.
  assert.equal(attachments.mimeParaServir('text/html'), 'application/octet-stream')
  assert.equal(attachments.mimeParaServir('image/svg+xml'), 'application/octet-stream')
  assert.equal(attachments.mimeParaServir(null), 'application/octet-stream')
})
