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

/* ---------------------------------------------------------------------------
 * El techo del sobrante
 * ------------------------------------------------------------------------- */

test('de una sesión no puede volver más tiempo del que se le asignó', () => {
  /*
    Pasó de verdad. El 2026-08-22 el huso de la conexión a MySQL dejaba
    `vence_at` tres horas adelantado, y al terminar la sesión 8 --- quince
    minutos vendidos, cincuenta y cinco usados --- el panel acreditó 140 minutos
    al banco del usuario. Tiempo canjeable salido de una fecha mal guardada.

    El techo es una verdad del negocio, no un parche contra ese bug: con la fecha
    bien no cambia nada, porque el restante nunca supera lo asignado.
  */
  const enDosHoras = new Date(Date.now() + 120 * 60 * 1000)
  const sobrante = sesiones.minutosSobrantes({
    id: 8, sin_cargo: false, minutos_asignados: 15, vence_at: enDosHoras
  })
  assert.equal(sobrante, 15, 'no puede devolver más de los 15 que se vendieron')
})

test('con la fecha bien, el techo no recorta nada', () => {
  const enDiezMinutos = new Date(Date.now() + 10 * 60 * 1000)
  const sobrante = sesiones.minutosSobrantes({
    id: 9, sin_cargo: false, minutos_asignados: 15, vence_at: enDiezMinutos
  })
  assert.ok(Math.abs(sobrante - 10) < 0.02, `esperaba ~10, dio ${sobrante}`)
})

test('una sesión regalada no devuelve nada: no se le descontó nada', () => {
  const sobrante = sesiones.minutosSobrantes({
    id: 10, sin_cargo: true, minutos_asignados: 15, vence_at: new Date(Date.now() + 600000)
  })
  assert.equal(sobrante, 0)
})

test('una sesión vencida no devuelve nada, y menos aún un número negativo', () => {
  const sobrante = sesiones.minutosSobrantes({
    id: 11, sin_cargo: false, minutos_asignados: 15, vence_at: new Date(Date.now() - 600000)
  })
  assert.equal(sobrante, 0)
})

/* ---------------------------------------------------------------------------
 * Las dos lógicas: gratis y paga
 * ------------------------------------------------------------------------- */

test('la gratis NO se financia con el saldo; la paga SÍ', () => {
  /*
    Es la línea que separa las dos lógicas, y de ella dependen tres cosas
    distintas: si al entregar la máquina se descuenta el banco, si al terminar
    vuelve el sobrante, y si el cartel de «terminar» puede prometer una
    devolución.

    Se pregunta por `minutos_por_sesion` y no por `clave === 'paga'` para que una
    clase nueva --- una promocional, una de empresa --- caiga sola del lado
    correcto según cómo se la configure.
  */
  assert.equal(sesiones.seFinanciaConSaldo({ minutos_por_sesion: 15 }), false, 'la gratis dura lo que dice la clase')
  assert.equal(sesiones.seFinanciaConSaldo({ minutos_por_sesion: 0 }), true, 'la paga dura lo que el usuario compró')
})

test('en la gratis, los minutos NO se acumulan', () => {
  /*
    El bug tal como se reportó: al terminar una sesión, el panel avisaba (y
    sumaba) los minutos que sobraban, también en la gratis. En la gratis el
    tiempo se REINICIA: son quince minutos por sesión, no un saldo.

    Acá se prueba la mitad del cálculo. La otra mitad --- que `terminar` sólo
    acredite si la clase lo permite --- vive en la condición
    `devolver && clase.acredita_sobrante`, que no se puede ejercitar sin destruir
    una máquina de verdad.
  */
  const enDiezMinutos = new Date(Date.now() + 10 * 60 * 1000)
  const sobrante = sesiones.minutosSobrantes({
    id: 20, sin_cargo: false, minutos_asignados: 15, vence_at: enDiezMinutos
  })
  // La función calcula el sobrante; quien decide si se acredita es la clase.
  assert.ok(sobrante > 0, 'el cálculo del sobrante es el mismo para las dos clases')
  assert.equal(sesiones.seFinanciaConSaldo({ minutos_por_sesion: 15 }), false,
    'y en la gratis nunca llega a acreditarse, porque no se financia con saldo')
})
