'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const sesiones = require('../src/services/sesiones')

/**
 * El «sin cargo» congela el reloj SIN borrar la fecha.
 *
 * ------------------------------------------------------------------------
 * QUE SE CUIDA ACA
 * ------------------------------------------------------------------------
 *
 * La tentacion al escribir esto era poner `vence_at` en NULL: es una linea menos
 * y hace lo mismo mientras el beneficio esta puesto. Lo que no hace es dejarlo
 * SACAR: la fecha original se perdio, y quitar el regalo obligaria a inventar
 * una nueva. Estos tests defienden esa distincion, que es todo el pedido.
 *
 * Se prueba la parte PURA --- que el sobrante no se acredite --- y se deja el
 * resto para la ruta, que si toca la base. `minutosSobrantes` es donde el error
 * costaria plata: una sesion regalada que al terminarse acredita minutos estaria
 * FABRICANDO tiempo pago a partir de un regalo, y eso se canjea.
 */

test('una sesion sin cargo no acredita ningun sobrante', () => {
  // Vence dentro de una hora: sin la marca, sobrarian 60 minutos.
  //
  // `minutos_asignados` va explicito desde que el sobrante tiene techo: no puede
  // volver mas tiempo del que se asigno, asi que una sesion sin ese dato no
  // devuelve nada. El porque del techo esta en `sesiones.js` --- una fecha mal
  // guardada llego a acreditar 140 minutos de una sesion de 15 ---.
  const dentroDeUnaHora = new Date(Date.now() + 3600_000).toISOString()
  const base = { vence_at: dentroDeUnaHora, minutos_asignados: 60 }

  assert.equal(
    Math.round(sesiones.minutosSobrantes({ ...base, sin_cargo: false })),
    60,
    'sin la marca tiene que devolver lo que sobra'
  )
  assert.equal(
    sesiones.minutosSobrantes({ ...base, sin_cargo: true }),
    0,
    'con la marca no se acredita nada: el tiempo era regalado, no comprado'
  )
})

test('el sobrante de una sesion sin cargo YA VENCIDA tampoco es negativo', () => {
  // El caso que aparece al quitar el beneficio tarde: la fecha guardada quedo en
  // el pasado. No puede volver un numero negativo al banco.
  const ayer = new Date(Date.now() - 86_400_000).toISOString()
  assert.equal(sesiones.minutosSobrantes({ vence_at: ayer, sin_cargo: true }), 0)
  assert.equal(sesiones.minutosSobrantes({ vence_at: ayer, sin_cargo: false }), 0)
})

test('sin vencimiento no hay sobrante, con o sin la marca', () => {
  assert.equal(sesiones.minutosSobrantes({ vence_at: null, sin_cargo: false }), 0)
  assert.equal(sesiones.minutosSobrantes({ vence_at: null, sin_cargo: true }), 0)
})
