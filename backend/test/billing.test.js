'use strict'

// El intervalo del ciclo se fija ANTES de requerir nada, porque `config` lee el
// entorno una sola vez al cargarse y `billing` deriva de ahi el minimo para
// crear. `node --test` corre cada archivo en su propio proceso, asi que esto no
// contamina a los demas y el test no depende del .env de la maquina.
process.env.BILLING_CYCLE_INTERVAL_MS = '60000'

const test = require('node:test')
const assert = require('node:assert/strict')

const { montoMinimoParaCrear, perdonDeArranqueMinutos } = require('../src/services/billing')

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
 * El perdon de arranque.
 *
 * `startDomain` vuelve cuando QEMU levanto, no cuando la VM se puede usar. Estos
 * minutos son lo que no se cobra mientras el huesped termina de arrancar.
 */

test('Windows se lleva un perdon mucho mas largo que Linux', () => {
  // Nueve minutos es el mismo presupuesto que `windowsCredentials.reintentar`
  // (540_000 ms) le da al agente para aparecer: cloudbase-init es el lento, y
  // cobrarle al usuario esa espera es cobrarle una VM a la que no puede entrar.
  assert.equal(perdonDeArranqueMinutos('windows'), 9)
  assert.equal(perdonDeArranqueMinutos('linux'), 1)
  assert.ok(perdonDeArranqueMinutos('windows') > perdonDeArranqueMinutos('linux'))
})

test('una familia desconocida no se queda sin perdon', () => {
  // `vms.os_family` admite 'unknown' por la deteccion de SO, y el dia que se
  // agregue una familia nueva nadie se va a acordar de esta tabla. Que caiga en
  // el perdon de Linux y no en `undefined`, que en el INTERVAL seria un error de
  // SQL en pleno alta.
  assert.equal(perdonDeArranqueMinutos('unknown'), 1)
  assert.equal(perdonDeArranqueMinutos(undefined), 1)
  assert.equal(perdonDeArranqueMinutos('freebsd'), 1)
})
