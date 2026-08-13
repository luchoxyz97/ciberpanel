'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const config = require('../src/config')
const isoLibrary = require('../src/services/isoLibrary')

/**
 * Se apunta `isosPath` a un directorio temporal en vez de leer el del host: el
 * test tiene que valer en cualquier maquina, y los ISOs de verdad pesan GB.
 */
async function conDirectorio (fn) {
  const original = config.infra.isosPath
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isos-test-'))
  config.infra.isosPath = dir
  try {
    // `await` y no `return fn(dir)`: sin esperar, el `finally` restauraria la
    // ruta antes de que el cuerpo asincronico del test llegue a leerla.
    return await fn(dir)
  } finally {
    config.infra.isosPath = original
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('list: devuelve solo archivos .iso, ordenados', async () => {
  await conDirectorio(async (dir) => {
    fs.writeFileSync(path.join(dir, 'ubuntu.iso'), 'x')
    fs.writeFileSync(path.join(dir, 'debian.iso'), 'xx')
    fs.writeFileSync(path.join(dir, 'notas.txt'), 'no soy un iso')
    fs.mkdirSync(path.join(dir, 'subcarpeta.iso')) // un directorio con la extension

    const isos = await isoLibrary.list()
    assert.deepEqual(isos.map((i) => i.filename), ['debian.iso', 'ubuntu.iso'])
    assert.equal(isos[1].size_bytes, 1)
  })
})

test('list: acepta la extension en mayusculas', async () => {
  await conDirectorio(async (dir) => {
    fs.writeFileSync(path.join(dir, 'WINDOWS.ISO'), 'x')
    const isos = await isoLibrary.list()
    assert.deepEqual(isos.map((i) => i.filename), ['WINDOWS.ISO'])
  })
})

test('list: un directorio inexistente devuelve vacio, no revienta', async () => {
  const original = config.infra.isosPath
  config.infra.isosPath = '/no/existe/este/directorio/de/isos'
  try {
    // Una instalacion nueva no tiene por que tenerlo, y "no hay ninguno" es una
    // respuesta que la pantalla sabe mostrar.
    assert.deepEqual(await isoLibrary.list(), [])
  } finally {
    config.infra.isosPath = original
  }
})

test('resolve: devuelve la ruta absoluta de un ISO que existe', async () => {
  await conDirectorio(async (dir) => {
    fs.writeFileSync(path.join(dir, 'ubuntu.iso'), 'x')
    assert.equal(await isoLibrary.resolve('ubuntu.iso'), path.join(dir, 'ubuntu.iso'))
  })
})

test('resolve: rechaza el path traversal', async () => {
  await conDirectorio(async (dir) => {
    fs.writeFileSync(path.join(dir, 'ubuntu.iso'), 'x')
    for (const intento of ['../../etc/passwd', '../ubuntu.iso', '/etc/shadow', 'ubuntu.iso/../../x']) {
      await assert.rejects(() => isoLibrary.resolve(intento), (e) => e.status === 404)
    }
  })
})

test('resolve: rechaza lo que esta adentro pero no es un ISO servible', async () => {
  await conDirectorio(async (dir) => {
    fs.writeFileSync(path.join(dir, 'notas.txt'), 'x')
    fs.mkdirSync(path.join(dir, 'carpeta.iso'))
    // Comparar contra el listado real -- y no solo comprobar que no se sale del
    // directorio -- es lo que descarta estos dos.
    await assert.rejects(() => isoLibrary.resolve('notas.txt'), (e) => e.status === 404)
    await assert.rejects(() => isoLibrary.resolve('carpeta.iso'), (e) => e.status === 404)
  })
})

test('driversIso: toma el virtio-win mas nuevo y null si no hay', async () => {
  await conDirectorio(async (dir) => {
    assert.equal(await isoLibrary.driversIso(), null)

    fs.writeFileSync(path.join(dir, 'virtio-win-0.1.240.iso'), 'x')
    fs.writeFileSync(path.join(dir, 'virtio-win-0.1.285.iso'), 'x')
    fs.writeFileSync(path.join(dir, 'ubuntu.iso'), 'x')
    // El nombre lleva la version: clavarla en la configuracion obligaria a
    // editarla cada vez que se baja una nueva.
    assert.equal(await isoLibrary.driversIso(), path.join(dir, 'virtio-win-0.1.285.iso'))
  })
})

test('assertInsideIsos: no deja escapar del directorio', async () => {
  await conDirectorio((dir) => {
    assert.equal(isoLibrary.assertInsideIsos(path.join(dir, 'x.iso')), path.join(dir, 'x.iso'))
    assert.throws(() => isoLibrary.assertInsideIsos('/etc/passwd'), /operacion rechazada/)
  })
})
