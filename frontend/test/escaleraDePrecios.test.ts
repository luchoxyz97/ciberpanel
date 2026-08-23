import test from 'node:test'
import assert from 'node:assert/strict'

import { paquetesQueNadieCompraria } from '../src/features/admin/tiempo/escaleraDePrecios.ts'

/**
 * La lista de precios que se vendió mal, dos veces, en producción.
 *
 * Las dos veces el error fue el mismo de fondo — un paquete que ningún cliente
 * racional compraría — y las dos veces no lo dijo nada: la pantalla mostraba el
 * precio por MINUTO, que es un número que nadie compara de memoria.
 *
 * Los casos de abajo son los datos reales que estuvieron cargados.
 */

test('el pack más largo que sale menos plata mata al corto', () => {
  // Estuvo así en producción: dos horas a $3.599 contra una hora a $3.999.
  const rotos = paquetesQueNadieCompraria([
    { nombre: '1 hora', minutos: 60, precio: 3999 },
    { nombre: '2 horas', minutos: 120, precio: 3599 },
    { nombre: '3 horas', minutos: 180, precio: 12999 }
  ])
  const uno = rotos.find((r) => r.nombre === '1 hora')
  assert.ok(uno, 'el de una hora es invendible: el de dos da más tiempo por menos plata')
  assert.equal(uno.precio, 3599)
})

test('dos paquetes chicos que le ganan a uno grande también lo matan', () => {
  const rotos = paquetesQueNadieCompraria([
    { nombre: '1 hora', minutos: 60, precio: 3999 },
    { nombre: '2 horas', minutos: 120, precio: 3599 },
    { nombre: '3 horas', minutos: 180, precio: 12999 }
  ])
  const tres = rotos.find((r) => r.nombre === '3 horas')
  assert.ok(tres, 'dos packs de dos horas dan cuatro horas por $7.198')
  assert.equal(tres.precio, 7198)
  assert.equal(tres.como, '2 horas + 2 horas')
})

test('la escalera que quedó en producción no tiene ningún paquete invendible', () => {
  assert.deepEqual(paquetesQueNadieCompraria([
    { nombre: '1 hora', minutos: 60, precio: 1900 },
    { nombre: '3 horas', minutos: 180, precio: 4900 },
    { nombre: '5 horas', minutos: 300, precio: 7500 },
    { nombre: '10 horas', minutos: 600, precio: 13900 }
  ]), [])
})

test('un paquete no se declara invendible contra sí mismo', () => {
  assert.deepEqual(paquetesQueNadieCompraria([
    { nombre: '1 hora', minutos: 60, precio: 1900 }
  ]), [])
})

test('dos paquetes del mismo tiempo a distinto precio: sobra el caro', () => {
  const rotos = paquetesQueNadieCompraria([
    { nombre: 'Hora', minutos: 60, precio: 1900 },
    { nombre: 'Hora promo', minutos: 60, precio: 1500 }
  ])
  assert.equal(rotos.length, 1)
  assert.equal(rotos[0].nombre, 'Hora')
})
