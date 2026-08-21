'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { resolverDisponibilidad } = require('../src/routes/payments')

/**
 * `resolverDisponibilidad` es pura y no toca la base, asi que se prueba directo.
 *
 * Lo que se fija aca no es "que devuelve": es la PRECEDENCIA de los motivos y el
 * invariante de que el panel nunca se queda sin ninguna forma de cargar saldo
 * por accidente. Las dos cosas son decisiones de producto que un refactor puede
 * romper sin que nada mas se entere.
 */

const BASE = {
  topupMode: 'gateway',
  mpConfigured: true,
  hayBloques: true,
  supportEmail: 'soporte@ejemplo.com',
  puedeAbrirTicket: true
}

const con = (extra) => resolverDisponibilidad({ ...BASE, ...extra })

test('con la pasarela andando NO se ofrece el camino manual', () => {
  // El manual es un RESPALDO, no una opcion paralela. Ofrecer las dos a la vez
  // le da al usuario una via mas lenta para lo mismo, y a quien atiende,
  // tickets que no hacian falta.
  const r = con({})
  assert.equal(r.gateway.available, true)
  assert.equal(r.gateway.reason, null)
  assert.equal(r.manual.available, false)
  assert.equal(r.manual.reason, 'gateway_available')
  // Vacio aunque los canales existan: no se dibujan botones que no se ofrecen.
  assert.deepEqual(r.manual.channels, [])
})

test('modo manual: la pasarela queda apagada AUNQUE haya token y precio', () => {
  const r = con({ topupMode: 'manual' })
  assert.equal(r.gateway.available, false)
  assert.equal(r.gateway.reason, 'disabled')
  assert.equal(r.manual.available, true)
})

test('sin token de la pasarela el motivo es not_configured, no disabled', () => {
  const r = con({ mpConfigured: false })
  assert.equal(r.gateway.reason, 'not_configured')
  // El camino manual sigue disponible: es justamente el que salva la situacion.
  assert.equal(r.manual.available, true)
})

test('con el precio del credito en cero el motivo es no_price', () => {
  const r = con({ hayBloques: false })
  assert.equal(r.gateway.reason, 'no_price')
})

test('la precedencia es disabled > not_configured > no_price', () => {
  // Los tres motivos ciertos a la vez. Tiene que ganar la decision humana: si el
  // superadmin apago la pasarela, contestar "falta el token" manda al usuario a
  // reportar un problema de configuracion que no existe.
  const r = con({ topupMode: 'manual', mpConfigured: false, hayBloques: false })
  assert.equal(r.gateway.reason, 'disabled')

  // Y entre las dos que quedan, primero la infraestructura y despues el precio.
  assert.equal(con({ mpConfigured: false, hayBloques: false }).gateway.reason, 'not_configured')
})

test('los canales se derivan de las precondiciones, no se configuran', () => {
  // Se mira con la pasarela apagada, que es cuando el manual se ofrece.
  const sinPasarela = (extra) => con({ topupMode: 'manual', ...extra })
  assert.deepEqual(sinPasarela({ supportEmail: null }).manual.channels, ['ticket'])
  assert.deepEqual(sinPasarela({ puedeAbrirTicket: false }).manual.channels, ['email'])
})

test('el manual aparece por CUALQUIER motivo que deje la pasarela sin servir', () => {
  // Los tres casos de "no hay metodo de pago o esta desactivado el cobro".
  for (const [caso, extra] of [
    ['apagada por el operador', { topupMode: 'manual' }],
    ['sin token', { mpConfigured: false }],
    ['sin precio', { hayBloques: false }]
  ]) {
    const r = con(extra)
    assert.equal(r.gateway.available, false, caso)
    assert.equal(r.manual.available, true, `${caso}: el manual tiene que aparecer como respaldo`)
  }
})

test('modo manual sin ningun canal: no_channel y no disponible', () => {
  const r = con({ topupMode: 'manual', supportEmail: null, puedeAbrirTicket: false })
  assert.equal(r.manual.available, false)
  assert.equal(r.manual.reason, 'no_channel')
})

test('nunca quedan los dos caminos apagados por accidente', () => {
  // El invariante que justifica el enum de tres valores en vez de dos booleanos.
  // Se recorre TODA la combinatoria: si algun dia alguien agrega un modo o un
  // motivo, este test es el que avisa.
  const modos = ['gateway', 'manual']
  const bools = [true, false]
  const precios = [0, 1650]

  for (const topupMode of modos) {
    for (const mpConfigured of bools) {
      for (const creditPrice of precios) {
        for (const puedeAbrirTicket of bools) {
          for (const supportEmail of [null, 'soporte@ejemplo.com']) {
            const r = resolverDisponibilidad({ topupMode, mpConfigured, creditPrice, supportEmail, puedeAbrirTicket })
            if (r.gateway.available || r.manual.available) continue

            // Si los dos estan apagados, tiene que haber una causa nombrable y
            // ajena a la bandera: o el operador eligio solo pasarela y la
            // pasarela no esta lista, o no hay ningun canal manual disponible.
            // Con el manual derivado, la UNICA forma de quedar sin ninguna via
            // es que la pasarela no sirva Y no haya ningun canal manual.
            const causaLegitima = r.manual.reason === 'no_channel'

            assert.ok(causaLegitima,
              `modo=${topupMode} mp=${mpConfigured} precio=${creditPrice} ticket=${puedeAbrirTicket} correo=${Boolean(supportEmail)} ` +
              `deja al usuario sin ninguna forma de cargar saldo (gateway=${r.gateway.reason}, manual=${r.manual.reason})`)
          }
        }
      }
    }
  }
})
