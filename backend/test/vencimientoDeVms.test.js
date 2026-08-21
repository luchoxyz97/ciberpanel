'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const vencimiento = require('../src/services/vencimientoDeVms')

/**
 * El barrido de vencimientos no puede tocar de mas.
 *
 * Se prueba la CONSULTA y no la pasada entera: lo que puede salir caro acá es
 * apagar una maquina que no correspondia, y eso lo decide el `where`. La consulta
 * se arma con knex y no se ejecuta --- `toSQL()` la vuelve texto ---, asi que el
 * test no depende de la base ni deja nada apagado.
 *
 * Las tres condiciones que defiende, y por que cada una:
 *
 *  - `expira_at` no nulo y pasado. Lo obvio.
 *  - `sin_cargo = false`. Es el interruptor entero: sin esta linea, el beneficio
 *    no serviria para nada porque el barrido apagaria igual.
 *  - `xml_gestionado_por_panel = true`. Las importadas del host quedan afuera
 *    aunque alguien les ponga fecha: su XML y su red los administra otro, y
 *    apagarlas es lo mas cerca que hay de tocarlas.
 */

test('la consulta filtra por fecha, por sin_cargo y por XML del panel', () => {
  const { sql, bindings } = vencimiento.consultaDeVencidas().toSQL()
  const plano = sql.toLowerCase()

  assert.match(plano, /`expira_at` is not null/, 'sin fecha no vence nada')
  assert.match(plano, /`expira_at` < current_timestamp/, "solo las ya pasadas")
  assert.match(plano, /`sin_cargo` = \?/, 'el beneficio tiene que filtrar')
  assert.match(plano, /`xml_gestionado_por_panel` = \?/, 'las importadas no se tocan')

  // Los dos booleanos, en orden: `sin_cargo` en false, `xml...` en true. Si
  // alguno se diera vuelta el `where` seguiria pareciendo correcto y haria lo
  // contrario --- apagar justo las regaladas, o solo las importadas.
  assert.deepEqual(bindings, [false, true])
})

test('no selecciona mas columnas de las que usa', () => {
  // `select('id', 'name')` y no `select('*')`: el barrido recorre todas las VMs
  // cada minuto, y traerse el XML y los blobs de cada una para leer dos campos
  // es trabajo que nadie mira.
  const { sql } = vencimiento.consultaDeVencidas().toSQL()
  assert.match(sql, /select `id`, `name`/)
})
