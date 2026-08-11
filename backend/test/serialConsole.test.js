'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')

const serialConsole = require('../src/services/serialConsole')

/**
 * La regresion del 10/08/2026: abrir el pty de una VM con el modo `'r+'` hacia que el
 * kernel se lo asignara al backend como TERMINAL DE CONTROL --pasa cuando el que abre
 * es lider de sesion sin tty, que es exactamente como systemd corre el servicio-- y a
 * partir de ahi el SIGHUP de esa terminal, disparado al morir el QEMU de la VM, mataba
 * la API entera en silencio.
 *
 * Lo unico que hay que sostener para que no vuelva son las FLAGS del `open`, asi que se
 * prueban ahi: se espia `fs.openSync` en vez de armar un pty de verdad. Un pty exigiria
 * `openpty(3)` --que Node no expone-- o un binario externo, y un test que depende de eso
 * termina salteandose solo el dia que falta, que para una guarda es peor que no estar.
 */
function flagsDeUnaApertura (path = '/dev/pts/99') {
  const original = fs.openSync
  let vistas = null
  fs.openSync = (p, flags) => { vistas = { p, flags }; return 42 }
  try {
    const fd = serialConsole.abrirPty(path)
    assert.equal(fd, 42, 'abrirPty tiene que devolver el fd que le dio el kernel')
  } finally {
    fs.openSync = original
  }
  return vistas
}

test('la consola serie NO adopta el pty como terminal de control (O_NOCTTY)', () => {
  const { flags } = flagsDeUnaApertura()

  assert.equal(
    typeof flags, 'number',
    'las flags tienen que ser numericas: el modo string `\'r+\'` NO puede pedir O_NOCTTY, ' +
    'y volver a el es exactamente el bug que tiro abajo el panel'
  )
  assert.ok(
    (flags & fs.constants.O_NOCTTY) !== 0,
    'falta O_NOCTTY: el pty de la VM quedaria como terminal de control del backend, y su ' +
    'SIGHUP mataria la API cuando se apague esa VM'
  )
})

test('la consola serie sigue siendo interactiva (O_RDWR)', () => {
  const { flags } = flagsDeUnaApertura()

  // El modo de acceso son los DOS BITS BAJOS, y hay que aislarlos con una mascara: no
  // sirve `flags & O_RDWR` porque O_RDONLY vale 0 y ese `and` daria "hay lectura" hasta
  // con la consola abierta de solo escritura. La mascara es O_ACCMODE en C, pero Node no
  // la expone en `fs.constants` --se verifico: da `undefined`, y `flags & undefined` es 0,
  // que hacia fallar a este mismo test-- asi que va escrita, que ademas es un valor fijo
  // del ABI de Linux.
  const O_ACCMODE = 0o3
  assert.equal(
    flags & O_ACCMODE, fs.constants.O_RDWR,
    'la consola tiene que abrirse en lectura Y escritura, o el usuario no puede tipear'
  )
})

test('se abre el pty que se pidio, sin reescribir la ruta', () => {
  const { p } = flagsDeUnaApertura('/dev/pts/7')

  assert.equal(p, '/dev/pts/7')
})
