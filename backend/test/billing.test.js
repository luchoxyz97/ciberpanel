'use strict'

// El intervalo del ciclo se fija ANTES de requerir nada, porque `config` lee el
// entorno una sola vez al cargarse y `billing` deriva de ahi el minimo para
// crear. `node --test` corre cada archivo en su propio proceso, asi que esto no
// contamina a los demas y el test no depende del .env de la maquina.
process.env.BILLING_CYCLE_INTERVAL_MS = '60000'

const test = require('node:test')
const assert = require('node:assert/strict')

const { montoMinimoParaCrear } = require('../src/services/billing')
const { debeSalirDeTrial } = require('../src/routes/billing')

/**
 * Lo que hace falta tener para crear, la mitad pura de `assertCanAfford`.
 *
 * Antes esa puerta comparaba contra la tarifa horaria pelada, o sea que exigia
 * una HORA de saldo cuando el cobro se prorratea al segundo y el ciclo corre cada
 * minuto. Estos numeros son los que dicen que ahora pide un ciclo y no sesenta.
 */

/** Plan Estandar: 10 creditos al mes sobre 730 h. */
const ESTANDAR_POR_HORA = 10 / 730

test('con la cadencia de un minuto, crear pide un minuto de saldo', () => {
  const exigido = montoMinimoParaCrear(ESTANDAR_POR_HORA)

  // 0,013699 / 60. El numero importa: es el que separa "un minuto" de los
  // errores de unidad faciles -dividir por 3600 o por 60000 en vez de por
  // 3.600.000- que darian 0,0000038 o 0,00000023.
  assert.ok(Math.abs(exigido - 0.000228) < 0.000001, `exigido = ${exigido}`)
  assert.equal(exigido, ESTANDAR_POR_HORA / 60)
})

test('ya no pide una hora', () => {
  // La regresion concreta que este cambio arregla: con saldo para varios minutos
  // -pero menos de una hora- el alta tiene que pasar.
  const saldoDeCincoMinutos = ESTANDAR_POR_HORA * 5 / 60
  assert.ok(montoMinimoParaCrear(ESTANDAR_POR_HORA) <= saldoDeCincoMinutos)
  assert.ok(montoMinimoParaCrear(ESTANDAR_POR_HORA) < ESTANDAR_POR_HORA)
})

test('tarifa cero no exige nada', () => {
  // El caso de las VMs exentas, que `assertCanAfford` ademas atajaba antes de
  // llegar hasta aca. Que de 0 igual evita que un exento quede bloqueado si algun
  // dia se saca ese atajo.
  assert.equal(montoMinimoParaCrear(0), 0)
})

/**
 * La regla que decide si una acreditacion a mano saca del trial.
 *
 * Importa mas de lo que parece: salir del trial habilita pedir una IPv4 publica
 * del pool, que son 17 en total y no se fabrican mas. Cada caso de abajo es una
 * forma concreta de regalar una sin querer.
 */

test('una recarga positiva con la casilla tildada saca del trial', () => {
  assert.equal(debeSalirDeTrial({ amount: 100, kind: 'topup', exitTrial: true }), true)
})

test('sin la casilla no saca del trial, y el default es no sacar', () => {
  assert.equal(debeSalirDeTrial({ amount: 100, kind: 'topup', exitTrial: false }), false)
  assert.equal(debeSalirDeTrial({ amount: 100, kind: 'topup', exitTrial: undefined }), false)
})

test('un ajuste NEGATIVO con la casilla tildada no saca del trial', () => {
  // El caso real: se tilda la casilla en una recarga, el formulario la conserva,
  // y el siguiente movimiento es un ajuste para corregir un monto. Quitar saldo
  // no puede habilitar una IP publica.
  assert.equal(debeSalirDeTrial({ amount: -100, kind: 'adjustment', exitTrial: true }), false)
})

test('un reembolso positivo no saca del trial', () => {
  // `amount > 0` no alcanza: devolverle plata a alguien no es cobrarle. Es el
  // caso que hace que el `kind === 'topup'` no sea redundante.
  assert.equal(debeSalirDeTrial({ amount: 100, kind: 'refund', exitTrial: true }), false)
})
