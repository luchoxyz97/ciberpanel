'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const sesiones = require('../src/services/sesiones')
const db = require('../src/db/knex')

/**
 * El corte al vencer: que sea AL SEGUNDO y no en la próxima pasada del barrido.
 *
 * ------------------------------------------------------------------------
 * QUÉ ESTABA ROTO
 * ------------------------------------------------------------------------
 *
 * Dos cosas distintas, y la segunda tapaba a la primera:
 *
 *  1. `vence_at` se guardaba tres horas tarde, por el huso de la conexión a
 *     MySQL. Eso lo cuida `relojDeLaBase.test.js`.
 *  2. Aun con la fecha bien, lo único que vencía sesiones era un barrido cada
 *     sesenta segundos. Quince minutos vendidos podían ser dieciséis.
 *
 * Esta prueba cuida la segunda: la cuenta que decide CUÁNDO suena el
 * despertador de cada sesión.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ SOLO LA CUENTA
 * ------------------------------------------------------------------------
 *
 * `programarCorte` arma un `setTimeout` y `dispararCorte` llama a `terminar`,
 * que destruye un dominio y borra un disco. Nada de eso se puede ejercitar
 * contra la base de verdad, que es la que usan estas pruebas.
 *
 * Por eso la decisión vive aparte y pura --- `esperaHastaElCorte` --- y lo que
 * se prueba es ella. El resto es un `setTimeout` de una línea.
 */

const EN_QUINCE_MINUTOS = () => new Date(Date.now() + 15 * 60 * 1000)
const HACE_UN_RATO = () => new Date(Date.now() - 5 * 60 * 1000)

test('una sesión activa se corta cuando dice su vence_at', () => {
  const espera = sesiones.esperaHastaElCorte({ estado: 'activa', vence_at: EN_QUINCE_MINUTOS(), sin_cargo: false })
  // Con tolerancia de un segundo: entre construir la fecha y leer el reloj pasa
  // tiempo real.
  assert.ok(Math.abs(espera - 15 * 60 * 1000) < 1000, `esperaba ~15 min, dio ${espera} ms`)
})

test('una que ya venció se corta YA, no se saltea', () => {
  // El 0 es lo que importa. Si esto devolviera `null`, una sesión que vencio
  // mientras el backend estaba caido quedaria sin despertador y volveria a
  // depender del barrido del minuto --- que es justo lo que se vino a arreglar.
  const espera = sesiones.esperaHastaElCorte({ estado: 'activa', vence_at: HACE_UN_RATO(), sin_cargo: false })
  assert.equal(espera, 0)
})

test('«sin cargo» no vence: es una decisión de un administrador', () => {
  const espera = sesiones.esperaHastaElCorte({ estado: 'activa', vence_at: HACE_UN_RATO(), sin_cargo: true })
  assert.equal(espera, null)
})

test('una que todavía está en la cola no tiene reloj', () => {
  // El reloj arranca al ENTREGAR la maquina, no al pedirla: nadie paga por
  // esperar.
  assert.equal(sesiones.esperaHastaElCorte({ estado: 'en_cola', vence_at: EN_QUINCE_MINUTOS() }), null)
})

test('una terminada no se vuelve a cortar', () => {
  assert.equal(sesiones.esperaHastaElCorte({ estado: 'terminada', vence_at: HACE_UN_RATO() }), null)
})

test('sin vence_at no hay corte que programar', () => {
  assert.equal(sesiones.esperaHastaElCorte({ estado: 'activa', vence_at: null }), null)
})

test('una fecha ilegible NO se convierte en un corte inmediato', () => {
  /*
    Es el caso que hay que cuidar de verdad. `new Date('cualquier cosa')` da
    `NaN`, y `setTimeout(fn, NaN)` no falla: dispara EN EL ACTO. O sea que una
    fila corrupta destruiria la maquina del usuario apenas se entrega, y desde
    afuera se veria como "se me apago sola" sin un solo error en el log.
  */
  assert.equal(sesiones.esperaHastaElCorte({ estado: 'activa', vence_at: 'no es una fecha' }), null)
})

test('un vencimiento absurdamente lejano no desborda el temporizador', () => {
  /*
    `setTimeout` guarda el retardo en 32 bits con signo. Por encima de 2^31-1 ms
    --- unos 24,8 días --- desborda y el temporizador dispara enseguida: otro
    camino al mismo "se me apago sola".
  */
  const dentroDeUnSiglo = new Date(Date.now() + 100 * 365 * 24 * 3600 * 1000)
  const espera = sesiones.esperaHastaElCorte({ estado: 'activa', vence_at: dentroDeUnSiglo })
  assert.ok(espera <= 2 ** 31 - 1, `${espera} desborda el setTimeout`)
  assert.ok(espera > 0)
})

test.after(() => db.destroy())
