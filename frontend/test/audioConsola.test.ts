import test from 'node:test'
import assert from 'node:assert/strict'

import {
  objetivoAlVivo, volumenDeMensaje, silencioDeMensaje, conCapacidadDeVolumen,
  ATRASO_MAXIMO, MARGEN_AL_VIVO
} from '../src/features/console/audioConsola.ts'

/**
 * El audio de la consola.
 *
 * Los dos bugs que estas funciones arreglan se reportaron el mismo día: el
 * sonido llegaba tarde, y silenciar los parlantes adentro de la VM no callaba
 * nada. Los dos son de administración del audio, no de reproducción.
 */

test('un atraso chico no se toca: saltar por unos milisegundos es un chasquido al pedo', () => {
  assert.equal(objetivoAlVivo(10, 9.9), null)
  assert.equal(objetivoAlVivo(10, 10 - ATRASO_MAXIMO), null)
})

test('un atraso grande salta cerca del final', () => {
  assert.equal(objetivoAlVivo(30, 0), 30 - MARGEN_AL_VIVO)
})

test('el salto no se muerde la cola', () => {
  // Es LA propiedad que sostiene todo esto: despues de saltar, el `timeupdate`
  // siguiente ve la misma situacion. Si volviera a saltar, seria un bucle, y un
  // bucle de saltos es audio picado. Por eso el margen tiene que ser menor que
  // el umbral.
  const destino = objetivoAlVivo(30, 0)
  assert.notEqual(destino, null)
  assert.equal(objetivoAlVivo(30, destino as number), null)
})

test('sin datos no se inventa un destino', () => {
  assert.equal(objetivoAlVivo(NaN, 0), null)
  assert.equal(objetivoAlVivo(Infinity, 0), null)
})

function mensajeDeVolumen (canales: number[]): ArrayBuffer {
  const b = new ArrayBuffer(1 + canales.length * 2)
  const dv = new DataView(b)
  dv.setUint8(0, canales.length)
  canales.forEach((v, i) => dv.setUint16(1 + i * 2, v, true))
  return b
}

test('el volumen del huésped se lee en la escala del elemento de audio', () => {
  assert.equal(volumenDeMensaje(mensajeDeVolumen([65535, 65535])), 1)
  assert.equal(volumenDeMensaje(mensajeDeVolumen([0, 0])), 0)
  assert.ok(Math.abs((volumenDeMensaje(mensajeDeVolumen([32768, 32768])) as number) - 0.5) < 0.001)
})

test('con el balance a un lado manda el canal más alto, no el promedio', () => {
  // Promediar aca bajaria el volumen a la mitad sin que nadie lo pida.
  assert.equal(volumenDeMensaje(mensajeDeVolumen([65535, 0])), 1)
})

test('un mensaje de volumen incompleto no apaga el sonido', () => {
  // Devolver 0 ante un mensaje que no se entiende seria silenciar la consola por
  // un error de lectura. Devolver null deja el volumen como estaba.
  assert.equal(volumenDeMensaje(new ArrayBuffer(0)), null)
  assert.equal(volumenDeMensaje(new ArrayBuffer(2)), null)
  assert.equal(volumenDeMensaje(mensajeDeVolumen([1, 1]).slice(0, 3)), null)
  assert.equal(volumenDeMensaje(null), null)
})

test('el silencio del huésped se lee como sí o no', () => {
  const si = new ArrayBuffer(1); new DataView(si).setUint8(0, 1)
  const no = new ArrayBuffer(1); new DataView(no).setUint8(0, 0)
  assert.equal(silencioDeMensaje(si), true)
  assert.equal(silencioDeMensaje(no), false)
  assert.equal(silencioDeMensaje(new ArrayBuffer(0)), null)
})

test('se anuncia la capacidad de volumen sin perder las que ya estaban', () => {
  const opus = 1 << 3
  const [caps] = conCapacidadDeVolumen([opus])
  assert.equal(caps & opus, opus, 'OPUS tiene que seguir anunciandose')
  assert.equal(caps & (1 << 1), 1 << 1, 'y ahora tambien VOLUME')
})

test('anunciar la capacidad no agranda el mensaje', () => {
  // El tamano del saludo se calcula ANTES de escribirlo y el bufer se reserva
  // con esa medida: un elemento de mas lo desborda y la consola no abre.
  assert.equal(conCapacidadDeVolumen([1 << 3]).length, 1)
  assert.deepEqual(conCapacidadDeVolumen([]), [])
})
