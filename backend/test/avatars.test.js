'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const avatars = require('../src/services/avatars')

/** Arma una data-URL con las firmas reales de cada formato. */
function dataUrl (mimeDeclarado, bytes, relleno = 400) {
  const buf = Buffer.concat([Buffer.from(bytes), Buffer.alloc(relleno, 0x42)])
  return `data:${mimeDeclarado};base64,${buf.toString('base64')}`
}

const JPEG = [0xFF, 0xD8, 0xFF, 0xE0]
const PNG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
const WEBP = [...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]

test('acepta los tres formatos y devuelve el mime SNIFFEADO', () => {
  assert.equal(avatars.parseDataUrl(dataUrl('image/jpeg', JPEG)).mime, 'image/jpeg')
  assert.equal(avatars.parseDataUrl(dataUrl('image/png', PNG)).mime, 'image/png')
  assert.equal(avatars.parseDataUrl(dataUrl('image/webp', WEBP)).mime, 'image/webp')
})

/**
 * EL CASO QUE JUSTIFICA TODO EL SNIFFEO.
 *
 * El `mime_type` lo elige quien sube. Si se guardara el declarado y despues se
 * devolviera como `Content-Type`, subir HTML diciendo que es PNG conseguiria que
 * el servidor lo sirva como documento, desde el origen de la API.
 */
test('rechaza un archivo cuyo contenido no coincide con el mime declarado', () => {
  // HTML crudo declarado como PNG: no matchea ninguna firma.
  const html = Buffer.from('<html><script>alert(1)</script></html>' + 'x'.repeat(400))
  assert.throws(
    () => avatars.parseDataUrl(`data:image/png;base64,${html.toString('base64')}`),
    (err) => err.status === 400 && /no es una imagen/.test(err.message)
  )

  // Y el caso mas fino: un JPEG de verdad, pero declarado como PNG.
  assert.throws(
    () => avatars.parseDataUrl(dataUrl('image/png', JPEG)),
    (err) => err.status === 400 && /dice ser image\/png pero en realidad es image\/jpeg/.test(err.message)
  )
})

test('rechaza formatos fuera de la lista, incluido SVG', () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  // SVG ni siquiera pasa la regex: no esta entre los mime aceptados. Queda
  // afuera aunque sea una imagen porque se sirve desde el origen de la API y un
  // SVG abierto directo EJECUTA el script que lleve adentro.
  assert.throws(
    () => avatars.parseDataUrl(`data:image/svg+xml;base64,${svg.toString('base64')}`),
    (err) => err.status === 400
  )
  assert.throws(() => avatars.parseDataUrl(`data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`), (e) => e.status === 400)
})

test('rechaza lo que no es una data-URL', () => {
  for (const malo of ['', null, undefined, 'https://ejemplo/foto.png', 'data:image/png,notbase64', 'data:text/html;base64,aGkK']) {
    assert.throws(() => avatars.parseDataUrl(malo), (err) => err.status === 400, `deberia rechazar: ${malo}`)
  }
})

test('acota el tamaño por arriba y por abajo', () => {
  assert.throws(
    () => avatars.parseDataUrl(dataUrl('image/png', PNG, 10)),
    (err) => err.status === 400 && /vacía o corrupta/.test(err.message),
    'menos del minimo'
  )
  assert.throws(
    () => avatars.parseDataUrl(dataUrl('image/png', PNG, avatars.MAX_BYTES + 1)),
    (err) => err.status === 400 && /máximo/.test(err.message),
    'mas del maximo'
  )
})

test('la clave es de 128 bits en hexadecimal y no se repite', () => {
  const vistas = new Set()
  for (let i = 0; i < 500; i++) {
    const k = avatars.nuevaClave()
    assert.match(k, /^[a-f0-9]{32}$/)
    vistas.add(k)
  }
  assert.equal(vistas.size, 500, 'sin colisiones: la clave es lo unico que protege la URL publica')
})

test('porClave rechaza cualquier cosa que no tenga forma de clave, sin consultar', async () => {
  // Si dejara pasar un valor arbitrario hasta la consulta, el endpoint publico
  // aceptaria entradas raras -- y ademas es una consulta de gusto por cada 404.
  for (const malo of ['', null, '../../etc/passwd', 'ABCDEF', 'z'.repeat(32), '1'.repeat(31)]) {
    assert.equal(await avatars.porClave(malo), null, `deberia rechazar: ${malo}`)
  }
})
