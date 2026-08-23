'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const presupuesto = require('../src/services/presupuesto')
const cola = require('../src/services/cola')
const sesiones = require('../src/services/sesiones')

/**
 * Las reglas del ciber que no hablan con la base.
 *
 * `presupuesto.evaluar`, `cola.estimar`, `sesiones.minutosSobrantes` y
 * `sesiones.minutosParaLaSesion` son aritmetica pura, y estan separadas de sus
 * consultas justamente para poder probarlas asi -- mismo criterio que
 * `hostCapacity.evaluar` en el panel de hosting. Ahi vive la decision; lo demas
 * es ir a buscar los numeros.
 */

const GRATIS = {
  id: 1, clave: 'gratis', enabled: true,
  max_sesiones: 8, max_vcpus: 16, max_memoria_mb: 16384,
  minutos_por_sesion: 15, acredita_sobrante: false, permite_extender: false
}
const PAGA = {
  id: 2, clave: 'paga', enabled: true,
  max_sesiones: 22, max_vcpus: 44, max_memoria_mb: 102400,
  minutos_por_sesion: 0, acredita_sobrante: true, permite_extender: true
}
const VACIO = { sesiones: 0, vcpus: 0, memoria_mb: 0 }

// --- Presupuesto -----------------------------------------------------------

test('con la clase vacia entra', () => {
  assert.deepEqual(presupuesto.evaluar(GRATIS, VACIO), { entra: true, motivo: null })
})

test('el tope de sesiones corta, y dice POR QUE', () => {
  // El motivo y no un booleano: "no hay lugar" y "la clase esta apagada" se
  // resuelven de formas distintas, y el que espera merece saber cual le toco.
  const lleno = { sesiones: 8, vcpus: 16, memoria_mb: 16384 }
  assert.deepEqual(presupuesto.evaluar(GRATIS, lleno), { entra: false, motivo: 'sin_lugar' })
})

test('el CPU puede cortar antes que las sesiones', () => {
  // Es el caso real de este host: 24 nucleos alcanzan para menos maquinas de las
  // que permite la RAM. Si sólo se mirara el conteo, se aceptarian sesiones que
  // el hierro no aguanta.
  const uso = { sesiones: 2, vcpus: 15, memoria_mb: 4096 }
  assert.deepEqual(presupuesto.evaluar(GRATIS, uso), { entra: false, motivo: 'sin_cpu' })
})

test('la memoria tambien corta por su cuenta', () => {
  const uso = { sesiones: 2, vcpus: 4, memoria_mb: 15360 }
  assert.deepEqual(presupuesto.evaluar(GRATIS, uso), { entra: false, motivo: 'sin_memoria' })
})

test('una clase apagada no acepta a nadie, aunque le sobre hierro', () => {
  assert.deepEqual(presupuesto.evaluar({ ...GRATIS, enabled: false }, VACIO),
    { entra: false, motivo: 'clase_apagada' })
})

test('LAS CLASES NO SE PRESTAN HIERRO', () => {
  // La propiedad que convierte la promesa paga en una promesa. Con la clase
  // gratis desbordada, la paga tiene que seguir aceptando: se evalua contra SU
  // presupuesto y nada mas.
  const gratisDesbordada = { sesiones: 8, vcpus: 16, memoria_mb: 16384 }
  assert.equal(presupuesto.evaluar(GRATIS, gratisDesbordada).entra, false)
  assert.equal(presupuesto.evaluar(PAGA, VACIO).entra, true)
})

// --- Cola ------------------------------------------------------------------

test('con lugar libre solo se espera el arranque', () => {
  assert.equal(cola.estimar(0, 2, [], 0), cola.SEGUNDOS_DE_ARRANQUE)
})

test('la espera sale de los vencimientos REALES, no de un promedio', () => {
  const ahora = 1_000_000
  const venc = [ahora + 60_000, ahora + 300_000]
  // Sin lugares libres, el primero de la fila espera al primer vencimiento.
  assert.equal(cola.estimar(0, 0, venc, ahora), 60 + cola.SEGUNDOS_DE_ARRANQUE)
  // El segundo, al segundo.
  assert.equal(cola.estimar(1, 0, venc, ahora), 300 + cola.SEGUNDOS_DE_ARRANQUE)
})

test('el arranque se suma SIEMPRE, incluso al que ya tiene lugar', () => {
  // Si no se contara, el reloj mentiria justo al final -- llega a cero y no pasa
  // nada --, que es cuando mas se lo mira.
  assert.ok(cola.estimar(0, 5, [], 0) >= cola.SEGUNDOS_DE_ARRANQUE)
})

test('sin vencimientos conocidos devuelve null en vez de inventar', () => {
  // La pantalla dice "en breve". Un tiempo falso es la forma mas rapida de
  // perder a quien espera.
  assert.equal(cola.estimar(3, 0, [], 0), null)
  assert.equal(cola.estimar(0, 0, [], 0), null)
})

test('un vencimiento ya pasado no da tiempo negativo', () => {
  const ahora = 1_000_000
  assert.equal(cola.estimar(0, 0, [ahora - 50_000], ahora), cola.SEGUNDOS_DE_ARRANQUE)
})

// --- Minutos ---------------------------------------------------------------

test('la sesion gratis dura lo que dice la clase, sin mirar el banco', () => {
  assert.equal(sesiones.minutosParaLaSesion(GRATIS, { minutos: 500 }), 15)
})

test('la sesion paga corre contra TODO el saldo', () => {
  // Un tope artificial obligaria a renovar cada hora sin que nadie gane nada.
  assert.equal(sesiones.minutosParaLaSesion(PAGA, { minutos: 137 }), 137)
  assert.equal(sesiones.minutosParaLaSesion(PAGA, { minutos: 0 }), 0)
})

test('lo que sobra se mide contra el vencimiento, no contra lo asignado', () => {
  // Cuando alguien extendio, lo asignado menos lo transcurrido da mal: el unico
  // dato correcto es `vence_at`.
  const dentroDeDiezMin = new Date(Date.now() + 10 * 60 * 1000)
  const sobra = sesiones.minutosSobrantes({ vence_at: dentroDeDiezMin, minutos_asignados: 999 })
  assert.ok(sobra > 9.9 && sobra <= 10, `sobraron ${sobra}`)
})

test('una sesion vencida no devuelve minutos negativos', () => {
  const hace5 = new Date(Date.now() - 5 * 60 * 1000)
  assert.equal(sesiones.minutosSobrantes({ vence_at: hace5 }), 0)
})

test('una sesion sin vencimiento no devuelve nada', () => {
  assert.equal(sesiones.minutosSobrantes({ vence_at: null }), 0)
})

// --- El nombre del dominio -------------------------------------------------

test('toda VM del ciber lleva el prefijo cb-', () => {
  // `virsh define` es global y en este host conviven maquinas que NO son del
  // ciber. Sin el prefijo, un nombre repetido pisaria un dominio ajeno.
  assert.equal(sesiones.nombreDeVm({ id: 7 }), 'cb-7')
  assert.match(sesiones.nombreDeVm({ id: 1234 }), /^cb-/)
})

/* ---------------------------------------------------------------------------
 * Lo que reserva una sesión que todavía no tiene máquina
 * ------------------------------------------------------------------------- */

/**
 * El join a `vms` es un LEFT: entre que una sesión pasa a `preparando` y que su
 * VM existe pasan unos treinta segundos, y en ese rato el lugar ya está tomado.
 * La pregunta es CUÁNTO cuenta mientras tanto.
 *
 * Contaba `TAMANIO_NOMINAL` --- 2 vCPU y 2048 MB ---, que era el tamaño de la
 * clase el día que se escribió. Hoy la gratis reparte 4096, así que contaba la
 * MITAD; y desde que cada plantilla puede tener su plan, un número fijo no se
 * parece a nada. Una clase que cuenta de menos deja entrar sesiones que no
 * entran, y eso no falla en el panel: falla adentro de QEMU.
 */
test('una sesión sin máquina todavía reserva lo que su plantilla va a pedir', () => {
  const base = { vcpus: 2, memoria_mb: 4096 }
  const planes = new Map([[7, { vcpus: 4, memoria_mb: 8192 }]])
  const reservado = (f) => planes.get(f.template_id) || base

  const filas = [
    // Una entregada: manda lo que la VM tiene DE VERDAD.
    { vcpus: 2, memory_mb: 4096, template_id: 9 },
    // Una en `preparando` sin VM, de una plantilla con plan propio.
    { vcpus: null, memory_mb: null, template_id: 7 },
    // Otra en `preparando` sin VM y sin plan: manda el tamaño de la clase.
    { vcpus: null, memory_mb: null, template_id: 9 }
  ]

  assert.deepEqual(presupuesto.sumarOcupado(filas, reservado),
    { sesiones: 3, vcpus: 8, memoria_mb: 16384 })
})

test('con el nominal viejo la cuenta daba de menos, que es el bug', () => {
  const filas = [{ vcpus: null, memory_mb: null, template_id: 9 }]
  const nominalViejo = () => ({ vcpus: 2, memoria_mb: 2048 })
  const real = () => ({ vcpus: 2, memoria_mb: 4096 })

  assert.equal(presupuesto.sumarOcupado(filas, nominalViejo).memoria_mb, 2048)
  assert.equal(presupuesto.sumarOcupado(filas, real).memoria_mb, 4096,
    'la sesión reserva lo que de verdad va a ocupar')
})

test('el presupuesto se evalúa contra el tamaño pedido y no contra uno fijo', () => {
  // Ocho sesiones de 2 vCPU llenan los 16 de la clase gratis. La novena no
  // entra ni con el tamaño más chico, y con uno grande tampoco: lo que se
  // prueba es que el `pedido` PARTICIPA de la cuenta.
  const casi = { sesiones: 7, vcpus: 14, memoria_mb: 14336 }
  assert.equal(presupuesto.evaluar(GRATIS, casi, { vcpus: 2, memoria_mb: 2048 }).entra, true)
  assert.equal(presupuesto.evaluar(GRATIS, casi, { vcpus: 4, memoria_mb: 2048 }).motivo, 'sin_cpu')
  assert.equal(presupuesto.evaluar(GRATIS, casi, { vcpus: 2, memoria_mb: 4096 }).motivo, 'sin_memoria',
    'con el tamaño real no entra, y con el nominal viejo habría entrado')
})
