'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { generarPassword, PALABRAS } = require('../src/services/palabrasFaciles')
const cloudInit = require('../src/services/cloudInit')

/**
 * La contraseña del ciber tiene un requisito que no es criptografico: se tiene
 * que poder tipear con el pulgar, en el teclado en pantalla, ADENTRO de la VM
 * --donde el portapapeles del navegador no llega--. Estos tests vigilan eso,
 * que es lo que se rompe en silencio.
 */

test('toda palabra de la lista se puede tipear en cualquier teclado', () => {
  // Sin tildes y sin ñ: el teclado del huesped puede estar en otra
  // distribucion, y una `ñ` que no se puede tipear es una maquina a la que no
  // se puede entrar. El modulo ya lo comprueba al cargar; esto lo deja escrito
  // como intencion, no solo como guarda.
  for (const p of PALABRAS) assert.match(p, /^[a-z]{3,9}$/, `"${p}" no es tipeable`)
})

test('no hay palabras repetidas: bajarian la entropia sin que se note', () => {
  assert.equal(new Set(PALABRAS).size, PALABRAS.length)
})

test('el formato cumple la politica de Windows sin relajar nada', () => {
  // Tres de cuatro categorias: mayuscula, minuscula y digito. Es lo que evita
  // tener que tocar la politica adentro de la imagen dorada, que seria un
  // cambio invisible en un .qcow2 que despues nadie vuelve a mirar.
  for (let i = 0; i < 300; i++) {
    const p = generarPassword()
    assert.match(p, /^[A-Z][a-z]+[A-Z][a-z]+[0-9]{2}$/, p)
    assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[0-9]/)
    assert.doesNotMatch(p, /[^A-Za-z0-9]/, `${p} trae un simbolo`)
  }
})

test('no repite: 2000 seguidas dan al menos 1900 distintas', () => {
  // No es una prueba de aleatoriedad -- para eso hace falta otra cosa-- sino de
  // que no haya un error tonto: un indice fijo, un cache, una semilla comun.
  const vistas = new Set()
  for (let i = 0; i < 2000; i++) vistas.add(generarPassword())
  assert.ok(vistas.size > 1900, `solo ${vistas.size} distintas de 2000`)
})

test('las dos familias generan el mismo formato', () => {
  // Windows y Linux comparten generador desde que el formato cumple la politica
  // por si solo. Si alguien vuelve a separarlas, este test dice que el contrato
  // era ese.
  assert.match(cloudInit.generateInitialPassword(), /^[A-Z][a-z]+[A-Z][a-z]+[0-9]{2}$/)
  assert.match(cloudInit.generateWindowsPassword(), /^[A-Z][a-z]+[A-Z][a-z]+[0-9]{2}$/)
})

test('la entropia declarada es la que hay', () => {
  // El comentario del modulo afirma ~23 bits y sobre eso se decidio que alcanza
  // con la consola como unica via. Si alguien recorta la lista a la mitad, la
  // afirmacion deja de ser cierta y hay que enterarse aca.
  const bits = Math.log2(PALABRAS.length ** 2 * 100)
  assert.ok(bits > 22, `la lista quedo en ${bits.toFixed(1)} bits`)
})
