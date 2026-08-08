'use strict'

const test = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const path = require('node:path')

/**
 * Todo modulo del backend carga, y ningun `module.exports` nombra algo que no
 * existe.
 *
 * Existe por un error concreto: una limpieza borro una funcion que seguia
 * listada en el `module.exports` de su archivo. `node --check` pasa -- es
 * sintaxis, no referencias -- y los tests pasaban porque ninguno tocaba ese
 * modulo. El backend recien reventaba al arrancar, con la API caida:
 *
 *     ReferenceError: cortarAccesoVpn is not defined
 *
 * Un `require` de cada archivo lo agarra en el acto. `server.js` queda afuera a
 * proposito: requerirlo LEVANTA el servidor y se pelearia por el puerto con el
 * que ya esta corriendo.
 */

const SRC = path.join(__dirname, '..', 'src')

function archivosJs (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const completo = path.join(dir, e.name)
    if (e.isDirectory()) return archivosJs(completo)
    return e.isFile() && e.name.endsWith('.js') ? [completo] : []
  })
}

const modulos = archivosJs(SRC).filter((f) => path.basename(f) !== 'server.js')

test('todos los modulos del backend cargan', () => {
  assert.ok(modulos.length > 10, `se esperaban varios modulos, se encontraron ${modulos.length}`)
  for (const archivo of modulos) {
    assert.doesNotThrow(() => require(archivo), `no carga: ${path.relative(SRC, archivo)}`)
  }
})

test('ningun export queda en undefined', () => {
  for (const archivo of modulos) {
    const exportado = require(archivo)
    // Un router de Express es una funcion; solo se recorren los objetos planos.
    if (!exportado || typeof exportado !== 'object') continue
    for (const [nombre, valor] of Object.entries(exportado)) {
      assert.notStrictEqual(
        valor, undefined,
        `${path.relative(SRC, archivo)} exporta "${nombre}" y vale undefined: quedo listado en module.exports sin definirse`
      )
    }
  }
})

test.after(async () => {
  // El pool de knex queda abierto por el require y el proceso no terminaria.
  await require(path.join(SRC, 'db', 'knex')).destroy()
})
