'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { esUrlDeImagen } = require('../src/routes/settings')

/**
 * El validador del isotipo.
 *
 * Merece prueba propia por donde termina el valor: en el `src` de una imagen que
 * se pinta en el LOGIN, o sea sin sesion y para todo el que entre. Un
 * `javascript:` que pase de largo es XSS almacenado con el alcance mas grande
 * que tiene este panel.
 */

test('esUrlDeImagen acepta rutas del propio sitio', () => {
  assert.equal(esUrlDeImagen('/isotipo.png'), true)
  assert.equal(esUrlDeImagen('/assets/marca/logo.svg'), true)
  // Con espacios alrededor, que es como llega de un copiar y pegar.
  assert.equal(esUrlDeImagen('  /isotipo.png  '), true)
})

test('esUrlDeImagen acepta http y https', () => {
  assert.equal(esUrlDeImagen('https://cdn.ejemplo.com/logo.png'), true)
  assert.equal(esUrlDeImagen('http://192.168.1.10/logo.png'), true)
})

test('esUrlDeImagen rechaza javascript:, en cualquier disfraz', () => {
  assert.equal(esUrlDeImagen('javascript:alert(1)'), false)
  // La normalizacion del navegador ignora mayusculas y espacios en blanco de
  // adentro del esquema. Por eso esto se valida con `new URL()` y no con un
  // regex: el regex pierde esta carrera.
  assert.equal(esUrlDeImagen('JaVaScRiPt:alert(1)'), false)
  assert.equal(esUrlDeImagen('  javascript:alert(1)'), false)
  assert.equal(esUrlDeImagen('java\tscript:alert(1)'), false)
})

test('esUrlDeImagen rechaza data: y otros esquemas', () => {
  assert.equal(esUrlDeImagen('data:text/html,<script>alert(1)</script>'), false)
  assert.equal(esUrlDeImagen('vbscript:msgbox(1)'), false)
  assert.equal(esUrlDeImagen('ftp://ejemplo.com/logo.png'), false)
  assert.equal(esUrlDeImagen('file:///etc/passwd'), false)
})

test('esUrlDeImagen rechaza la protocolo-relativa, que parece una ruta y no lo es', () => {
  // Empieza con `/`, asi que un chequeo ingenuo la tomaria por ruta local. Pero
  // apunta a OTRO dominio.
  assert.equal(esUrlDeImagen('//evil.tld/logo.png'), false)
  // Y la variante con barra invertida, que Windows y algunos navegadores
  // normalizan a `/`.
  assert.equal(esUrlDeImagen('/\\evil.tld/logo.png'), false)
})

test('esUrlDeImagen rechaza el vacio', () => {
  // El vacio es legitimo como VALOR --significa "sin icono"-- pero llega al
  // schema por la rama que lo convierte en NULL, no por esta. Aca es invalido.
  assert.equal(esUrlDeImagen(''), false)
  assert.equal(esUrlDeImagen('   '), false)
  assert.equal(esUrlDeImagen(null), false)
  assert.equal(esUrlDeImagen(undefined), false)
})

test('esUrlDeImagen rechaza texto suelto', () => {
  assert.equal(esUrlDeImagen('isotipo.png'), false)
  assert.equal(esUrlDeImagen('no soy una url'), false)
})
