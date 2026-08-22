'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const codigos = require('../src/services/codigosDeTiempo')

/**
 * Los codigos de tiempo.
 *
 * Se prueban las dos piezas PURAS --- la que decide si un codigo sirve y la que
 * genera el texto ---, que son donde estan las reglas. El canje en si toca la
 * base y una transaccion; lo que ahi importa (que dos canjes simultaneos no
 * pasen) no lo sostiene JavaScript sino el UNIQUE de la migracion, y probarlo de
 * verdad requiere concurrencia real contra MySQL.
 */

test('el alfabeto no tiene caracteres que se confundan al tipear', () => {
  // El codigo se dicta por telefono y se copia de un papel. `0`/`O` y `1`/`I`/`L`
  // son el error mas comun, y un canje que falla porque alguien leyo una O donde
  // habia un cero se lee como «el codigo no sirve».
  for (const c of '01OIL') {
    assert.ok(!codigos.ALFABETO.includes(c), `«${c}» no puede estar en el alfabeto`)
  }
  // Y en mayusculas: `normalizar` sube todo, así que una minuscula en el
  // alfabeto generaria codigos que nunca coinciden consigo mismos.
  assert.equal(codigos.ALFABETO, codigos.ALFABETO.toUpperCase())
})

test('sugerir da codigos del alfabeto, del largo pedido', () => {
  for (let i = 0; i < 50; i++) {
    const c = codigos.sugerir()
    assert.equal(c.length, 8)
    for (const ch of c) assert.ok(codigos.ALFABETO.includes(ch), `«${ch}» no es del alfabeto`)
  }
})

test('normalizar sube a mayúsculas y saca los espacios', () => {
  // Quien lo copia de un papel escribe «ab cd 12» o «AbCd12». Los dos tienen que
  // encontrar la misma fila.
  assert.equal(codigos.normalizar('  ab cd 12 '), 'ABCD12')
  assert.equal(codigos.normalizar('AbCd12'), 'ABCD12')
  assert.equal(codigos.normalizar(null), '')
  assert.equal(codigos.normalizar(undefined), '')
})

// --- Cuándo NO se puede canjear ---------------------------------------------

const VIGENTE = { enabled: true, vence_at: null, max_usos: 0, max_usos_por_cuenta: 1 }

test('un código vigente y sin usar se puede canjear', () => {
  assert.equal(codigos.motivoDeRechazo(VIGENTE, 0, 0), null)
})

test('un código que no existe o está apagado da el MISMO motivo', () => {
  // A propósito: distinguirlos le diría a quien prueba códigos al azar cuándo
  // acertó uno real pero apagado, que es media pista de más.
  assert.equal(codigos.motivoDeRechazo(null, 0, 0), 'noExiste')
  assert.equal(codigos.motivoDeRechazo({ ...VIGENTE, enabled: false }, 0, 0), 'noExiste')
})

test('el vencimiento se mide contra el instante que se le pasa', () => {
  const ahora = new Date('2026-08-22T12:00:00Z').getTime()
  const ayer = new Date('2026-08-21T12:00:00Z').toISOString()
  const mañana = new Date('2026-08-23T12:00:00Z').toISOString()

  assert.equal(codigos.motivoDeRechazo({ ...VIGENTE, vence_at: ayer }, 0, 0, ahora), 'vencido')
  assert.equal(codigos.motivoDeRechazo({ ...VIGENTE, vence_at: mañana }, 0, 0, ahora), null)
  // El instante exacto del vencimiento ya NO sirve: `<=`. Un código que vence
  // «a las 12» tiene que estar muerto a las 12:00:00.000.
  assert.equal(codigos.motivoDeRechazo({ ...VIGENTE, vence_at: new Date(ahora).toISOString() }, 0, 0, ahora), 'vencido')
})

test('los dos topes: el total y el de la cuenta', () => {
  const c = { ...VIGENTE, max_usos: 10, max_usos_por_cuenta: 2 }
  assert.equal(codigos.motivoDeRechazo(c, 9, 0), null, 'con 9 de 10 todavía entra')
  assert.equal(codigos.motivoDeRechazo(c, 10, 0), 'agotado')
  assert.equal(codigos.motivoDeRechazo(c, 0, 1), null, 'con 1 de 2 de la cuenta todavía entra')
  assert.equal(codigos.motivoDeRechazo(c, 0, 2), 'yaUsado')
})

test('cero significa «sin límite», en los dos topes', () => {
  // Y no «cero usos», que es lo que diría una lectura literal. Es más fácil de
  // escribir en un formulario que un campo vacío, y no existe la campaña de cero.
  const sinTope = { ...VIGENTE, max_usos: 0, max_usos_por_cuenta: 0 }
  assert.equal(codigos.motivoDeRechazo(sinTope, 999999, 999), null)
})

test('el tope total se evalúa ANTES que el de la cuenta', () => {
  // Los dos aplican, y el mensaje que se muestra es el primero que corta. El
  // total es el que no se puede arreglar de ninguna forma («ya se agotó»); el de
  // la cuenta es personal. Decir «ya lo usaste» sobre un código agotado mandaría
  // a la persona a pensar que el problema es suyo.
  const c = { ...VIGENTE, max_usos: 5, max_usos_por_cuenta: 1 }
  assert.equal(codigos.motivoDeRechazo(c, 5, 1), 'agotado')
})
