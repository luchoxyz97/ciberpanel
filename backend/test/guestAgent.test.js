'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { splitBudget } = require('../src/services/guestAgent')

/**
 * El reparto del presupuesto entre "esperar al agente" y "correr el script".
 *
 * El bug que motivo esto: `windowsNetwork` y `windowsCredentials` declaraban --
 * y documentaban-- que su `timeoutMs` era el presupuesto TOTAL, pero se lo
 * pasaban entero a `waitUntilReady` y al script le dejaban
 * `Math.max(5_000, vence - Date.now())`. Con un agente que aparecia tarde, al
 * script le quedaban 5 s, que no alcanzan ni para un sondeo. El sintoma era
 * `fallo -- no se pudo ejecutar el script en el huesped`, que ademas describia
 * mal lo que pasaba: el script nunca llegaba a correr.
 */

test('la suma de los dos tramos nunca pasa el total', () => {
  for (const total of [45_000, 120_000, 420_000, 540_000]) {
    const { agentMs, scriptMs } = splitBudget(total)
    assert.ok(agentMs + scriptMs <= total, `${total}: ${agentMs} + ${scriptMs} > ${total}`)
  }
})

test('al script SIEMPRE le queda un tramo utilizable', () => {
  // El minimo tiene que dar para varios sondeos de `guestExec`, contando que cada
  // `command()` puede tardar hasta 8 s (--timeout 5 de virsh + 3 s de gracia).
  for (const total of [45_000, 120_000, 420_000, 540_000]) {
    assert.ok(splitBudget(total).scriptMs >= 20_000, `${total} deja muy poco para el script`)
  }
})

test('el llamador interactivo de 45 s reparte sin desbordar Cloudflare', () => {
  // "Reparar red" pide 45 s por ser interactivo, y Cloudflare corta a los 100 s.
  // El 40% daria 18 s para el script, por debajo del minimo, asi que gana el piso
  // de 20 s y el agente se queda con el resto.
  const { agentMs, scriptMs } = splitBudget(45_000)
  assert.equal(scriptMs, 20_000)
  assert.equal(agentMs, 25_000)
  assert.equal(agentMs + scriptMs, 45_000)
})

test('el de fondo de 540 s le da al script el tope de 90 s', () => {
  // Es el reparto que el comentario de `windowsNetwork` ya declaraba ("los 420 de
  // espera al agente MAS los 120 del script") y que el codigo no hacia.
  const { agentMs, scriptMs } = splitBudget(540_000)
  assert.equal(scriptMs, 90_000)
  assert.equal(agentMs, 450_000)
})

test('un presupuesto absurdamente chico no deja al agente en cero', () => {
  const { agentMs, scriptMs } = splitBudget(1_000)
  assert.ok(agentMs >= 10_000)
  assert.ok(scriptMs >= 20_000)
})
