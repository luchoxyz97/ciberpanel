'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { cuandoSeLibera } = require('../src/services/sesiones')
const { ApiError } = require('../src/utils/errors')

/**
 * El tope diario de sesiones gratis.
 *
 * Lo que tapa: la unica restriccion que habia era no tener otra sesion viva,
 * asi que terminar una y pedir la siguiente daba tiempo gratis ilimitado.
 */

test('el 429 no es un 403: la cuenta puede, mas tarde', () => {
  const e = ApiError.tooManyRequests('Ya usaste tus 2 sesiones del día.', { tope: 2 })
  assert.equal(e.statusCode ?? e.status, 429)
  assert.equal(e.code, 'TOO_MANY_REQUESTS')
  assert.equal(e.details.tope, 2)
})

test('el momento en que se libera se dice como hora, no como fecha ISO', () => {
  const dentroDeUnRato = new Date(Date.now() + 90 * 60 * 1000)
  const dicho = cuandoSeLibera(dentroDeUnRato)
  assert.match(dicho, /^(a las|mañana a las) \d{2}:\d{2}$/)
  assert.ok(!dicho.includes('T'), 'no puede filtrarse un ISO al cartel')
})

test('si cae en otro día lo dice, porque «a las 08:15» a la noche se lee como que ya pasó', () => {
  const manana = new Date(Date.now() + 20 * 60 * 60 * 1000)
  const hoy = new Date()
  const cruzaElDia = manana.getDate() !== hoy.getDate()
  assert.equal(cuandoSeLibera(manana).startsWith('mañana'), cruzaElDia)
})

test('el cupo sale en snake_case, como el resto del cuerpo de la API', () => {
  // `liberaEn` en un cuerpo que es todo `minutos_gratis` / `en_gratis` llega a
  // la pantalla como `undefined`: el cartel se dibuja sin la hora y no rompe
  // nada visible. Se encontró probando desde la pantalla, no en los tests.
  const src = require('node:fs').readFileSync(require.resolve('../src/services/sesiones'), 'utf8')
  const cuerpo = src.slice(src.indexOf('async function cupoDelDia'), src.indexOf('async function pedir'))
  assert.match(cuerpo, /libera_en:/)
  assert.doesNotMatch(cuerpo, /\bliberaEn:/)
})
