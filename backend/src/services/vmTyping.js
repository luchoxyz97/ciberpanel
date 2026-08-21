'use strict'

const libvirtDomain = require('./libvirtDomain')
const { ApiError } = require('../utils/errors')

/**
 * Tipear texto ADENTRO de una VM, por `virsh send-key`.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE
 * ------------------------------------------------------------------------
 *
 * Es el porte de `templates/type-into-vm.sh`, que hasta ahora habia que correr
 * desde la consola del host. Lo necesita el armado de plantillas: una VM recien
 * instalada desde un DVD no tiene red, ni puertos publicados, ni guest agent --
 * literalmente ningun canal por el cual mandarle un comando-- y sin embargo hay
 * que correrle uno adentro para que instale el kit de aprovisionamiento.
 *
 * `send-key` inyecta pulsaciones en el teclado virtual, o sea POR DEBAJO de todo
 * eso: funciona igual que si alguien tecleara en la consola. Es el unico canal que
 * no depende de que el huesped colabore.
 *
 * Y es lo que hace usable la pantalla desde un telefono: escribir a mano
 * `powershell -ExecutionPolicy Bypass -File D:\payload\setup.ps1` sobre la consola,
 * con el teclado en pantalla, es exactamente el trabajo que este servicio
 * elimina.
 *
 * ------------------------------------------------------------------------
 * ASUME TECLADO en-US
 * ------------------------------------------------------------------------
 *
 * Igual que el script original, y por el mismo motivo: es la distribucion que
 * fija el propio `autounattend.xml`, y la que trae cualquier instalacion recien
 * hecha antes de que alguien la cambie. Con otra distribucion adentro del
 * huesped los simbolos salen cambiados -- las letras no --, porque lo que viaja
 * es la POSICION de la tecla y no el caracter.
 */

/** Caracteres que se mandan solos. */
const PLANAS = {
  a: 'KEY_A', b: 'KEY_B', c: 'KEY_C', d: 'KEY_D', e: 'KEY_E', f: 'KEY_F',
  g: 'KEY_G', h: 'KEY_H', i: 'KEY_I', j: 'KEY_J', k: 'KEY_K', l: 'KEY_L',
  m: 'KEY_M', n: 'KEY_N', o: 'KEY_O', p: 'KEY_P', q: 'KEY_Q', r: 'KEY_R',
  s: 'KEY_S', t: 'KEY_T', u: 'KEY_U', v: 'KEY_V', w: 'KEY_W', x: 'KEY_X',
  y: 'KEY_Y', z: 'KEY_Z',
  1: 'KEY_1', 2: 'KEY_2', 3: 'KEY_3', 4: 'KEY_4', 5: 'KEY_5',
  6: 'KEY_6', 7: 'KEY_7', 8: 'KEY_8', 9: 'KEY_9', 0: 'KEY_0',
  '-': 'KEY_MINUS', '=': 'KEY_EQUAL', '\\': 'KEY_BACKSLASH', ';': 'KEY_SEMICOLON',
  "'": 'KEY_APOSTROPHE', ',': 'KEY_COMMA', '.': 'KEY_DOT', '/': 'KEY_SLASH',
  ' ': 'KEY_SPACE', '[': 'KEY_LEFTBRACE', ']': 'KEY_RIGHTBRACE', '`': 'KEY_GRAVE'
}

/**
 * Caracteres que exigen Shift.
 *
 * ESTA TABLA ES EL PUNTO DE TODO EL ARCHIVO. QEMU infiere Shift para las LETRAS
 * -- mandar `KEY_A` con mayusculas activas produce `A`-- pero NO para los
 * simbolos: un `#` mandado como `KEY_3` a secas llega al huesped como `3`. Sin
 * esta mitad, un comando con `-ExecutionPolicy` o una ruta con `:` se escribe
 * mal adentro de la VM y falla con un error que no se parece en nada a la causa.
 */
const CON_SHIFT = {
  A: 'KEY_A', B: 'KEY_B', C: 'KEY_C', D: 'KEY_D', E: 'KEY_E', F: 'KEY_F',
  G: 'KEY_G', H: 'KEY_H', I: 'KEY_I', J: 'KEY_J', K: 'KEY_K', L: 'KEY_L',
  M: 'KEY_M', N: 'KEY_N', O: 'KEY_O', P: 'KEY_P', Q: 'KEY_Q', R: 'KEY_R',
  S: 'KEY_S', T: 'KEY_T', U: 'KEY_U', V: 'KEY_V', W: 'KEY_W', X: 'KEY_X',
  Y: 'KEY_Y', Z: 'KEY_Z',
  '!': 'KEY_1', '@': 'KEY_2', '#': 'KEY_3', $: 'KEY_4', '%': 'KEY_5',
  '^': 'KEY_6', '&': 'KEY_7', '*': 'KEY_8', '(': 'KEY_9', ')': 'KEY_0',
  _: 'KEY_MINUS', '+': 'KEY_EQUAL', '|': 'KEY_BACKSLASH', ':': 'KEY_SEMICOLON',
  '"': 'KEY_APOSTROPHE', '<': 'KEY_COMMA', '>': 'KEY_DOT', '?': 'KEY_SLASH',
  '{': 'KEY_LEFTBRACE', '}': 'KEY_RIGHTBRACE', '~': 'KEY_GRAVE'
}

/** Teclas sueltas que la pantalla puede pedir por nombre propio. */
const ESPECIALES = {
  enter: ['KEY_ENTER'],
  tab: ['KEY_TAB'],
  esc: ['KEY_ESC'],
  backspace: ['KEY_BACKSPACE'],
  // Win+R: el atajo con el que se abre «Ejecutar» en cualquier Windows, que es
  // por donde entra el comando cuando la VM esta en el escritorio.
  'win-r': ['KEY_LEFTMETA', 'KEY_R']
}

/**
 * Texto -> lista de combinaciones de teclas.
 *
 * Un caracter sin mapear ABORTA la traduccion entera en vez de omitirse. El
 * script original lo avisaba por stderr y seguia, que desde la consola se ve
 * pero desde el panel no: el operador apretaria el boton, la VM recibiria un
 * comando al que le falta un caracter, y el error que vuelve -- «no se reconoce
 * el termino»-- no se parece en nada a la causa. Pedir un caracter que no se
 * puede tipear es un error DEL PEDIDO, y se contesta como tal.
 */
function teclasPara (texto) {
  const combinaciones = []
  for (const ch of texto) {
    if (PLANAS[ch]) combinaciones.push([PLANAS[ch]])
    else if (CON_SHIFT[ch]) combinaciones.push(['KEY_LEFTSHIFT', CON_SHIFT[ch]])
    else throw ApiError.badRequest(`No se puede tipear el caracter "${ch}" con un teclado en-US`)
  }
  return combinaciones
}

/**
 * QEMU descarta pulsaciones que llegan mas rapido de lo que el huesped las lee.
 * Los 40 ms salen del script original, medidos contra un WinPE real.
 */
const PAUSA_MS = 40

const espera = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Tope de longitud. No es una defensa de seguridad -- quien llega hasta aca ya
 * tiene consola sobre la VM, que es estrictamente mas poder-- sino de latencia:
 * a 40 ms por tecla, mil caracteres son cuarenta segundos con el request abierto.
 */
const MAX_CARACTERES = 256

async function tipear (domain, texto) {
  if (texto.length > MAX_CARACTERES) {
    throw ApiError.badRequest(`El texto no puede pasar de ${MAX_CARACTERES} caracteres`)
  }
  const combinaciones = teclasPara(texto)
  for (const teclas of combinaciones) {
    await libvirtDomain.runVirsh(['send-key', domain, '--codeset', 'linux', ...teclas])
    await espera(PAUSA_MS)
  }
  return { caracteres: combinaciones.length }
}

/** Una tecla con nombre propio (Enter, Win+R...), sin pasar por la traduccion. */
async function tecla (domain, nombre) {
  const teclas = ESPECIALES[nombre]
  if (!teclas) throw ApiError.badRequest(`Tecla desconocida: "${nombre}"`)
  await libvirtDomain.runVirsh(['send-key', domain, '--codeset', 'linux', ...teclas])
  return { tecla: nombre }
}

module.exports = { teclasPara, tipear, tecla, ESPECIALES, MAX_CARACTERES }
