import { code_to_scancode } from '../../vendor/spice-html5/code_to_scancode.js'
import type { KeyboardTarget } from './OnScreenKeyboard.tsx'
import { KEYSYM, F_KEYSYM, KP_DIGIT } from './keyboardLayout.ts'

/**
 * El puente entre el teclado en pantalla del panel y la consola.
 *
 * ---------------------------------------------------------------------------
 * POR QUÉ HACE FALTA TRADUCIR
 * ---------------------------------------------------------------------------
 *
 * `OnScreenKeyboard` trabaja con **keysyms de X11** (`0xff0d` es Enter) porque
 * es lo que esperaba el cliente anterior. La consola mueve **scancodes de PC**
 * (Enter es `0x1C`). Son dos alfabetos distintos para la misma tecla.
 *
 * El teclado no se toca: su contrato son dos métodos y su tabla de teclas
 * describe una distribución física real, con los anchos que hacen que las filas
 * cierren solas. Reescribirlo para que hable scancodes sería rehacer algo que
 * funciona para no escribir este archivo.
 *
 * ---------------------------------------------------------------------------
 * DOS SALTOS Y NO UNO
 * ---------------------------------------------------------------------------
 *
 * Acá se traduce **keysym → `KeyboardEvent.code`**, y el último tramo
 * —`code` → scancode— lo hace la tabla del cliente (`code_to_scancode.js`).
 *
 * Podría haberse escrito una tabla directa keysym → scancode. No se hizo porque
 * las teclas de navegación (flechas, Inicio, Supr, Ctrl derecho, la tecla de
 * Windows) llevan el prefijo `0xE0`, y esa tabla **ya existe y ya está probada**
 * del otro lado. Escribir una segunda al lado sería tener dos tablas que
 * describen lo mismo, y una de las dos se equivocaría sin que nadie lo note
 * hasta que alguien aprieta esa tecla.
 */

/** Un keysym → el `code` del `KeyboardEvent` que le corresponde. */
const CODIGO_POR_KEYSYM = new Map<number, string>()

const registrar = (keysym: number, code: string) => CODIGO_POR_KEYSYM.set(keysym, code)

// --- Letras -----------------------------------------------------------------
// El teclado manda el keysym de la MINÚSCULA y arma la mayúscula agregando
// Shift, así que solo hacen falta las de abajo.
for (let i = 0; i < 26; i++) {
  const letra = String.fromCharCode(97 + i)
  registrar(97 + i, `Key${letra.toUpperCase()}`)
  // Y la mayúscula igual, por si alguien manda el keysym directo: la misma
  // tecla física, que es lo que viaja.
  registrar(65 + i, `Key${letra.toUpperCase()}`)
}

// --- Dígitos y los símbolos que comparten su tecla --------------------------
// `1` y `!` son la MISMA tecla: lo que las separa es el Shift, y el Shift lo
// manda el teclado por su cuenta como una pulsación aparte.
const FILA_NUMEROS: Array<[string, string]> = [
  ['1', '!'], ['2', '@'], ['3', '#'], ['4', '$'], ['5', '%'],
  ['6', '^'], ['7', '&'], ['8', '*'], ['9', '('], ['0', ')']
]
for (const [digito, simbolo] of FILA_NUMEROS) {
  const code = `Digit${digito}`
  registrar(digito.charCodeAt(0), code)
  registrar(simbolo.charCodeAt(0), code)
}

// --- Símbolos, con su par de Shift ------------------------------------------
const SIMBOLOS: Array<[string, string, string]> = [
  ['-', '_', 'Minus'],
  ['=', '+', 'Equal'],
  ['[', '{', 'BracketLeft'],
  [']', '}', 'BracketRight'],
  ['\\', '|', 'Backslash'],
  [';', ':', 'Semicolon'],
  ["'", '"', 'Quote'],
  ['`', '~', 'Backquote'],
  [',', '<', 'Comma'],
  ['.', '>', 'Period'],
  ['/', '?', 'Slash']
]
for (const [plano, conShift, code] of SIMBOLOS) {
  registrar(plano.charCodeAt(0), code)
  registrar(conShift.charCodeAt(0), code)
}

// --- Teclas con nombre ------------------------------------------------------
const CON_NOMBRE: Array<[number, string]> = [
  [KEYSYM.Escape, 'Escape'],
  [KEYSYM.Tab, 'Tab'],
  [KEYSYM.CapsLock, 'CapsLock'],
  [KEYSYM.Return, 'Enter'],
  [KEYSYM.BackSpace, 'Backspace'],
  [KEYSYM.Space, 'Space'],
  [KEYSYM.ShiftL, 'ShiftLeft'],
  [KEYSYM.ShiftR, 'ShiftRight'],
  [KEYSYM.CtrlL, 'ControlLeft'],
  [KEYSYM.CtrlR, 'ControlRight'],
  [KEYSYM.AltL, 'AltLeft'],
  [KEYSYM.AltR, 'AltRight'],
  [KEYSYM.SuperL, 'MetaLeft'],
  [KEYSYM.SuperR, 'MetaRight'],
  [KEYSYM.Menu, 'ContextMenu'],
  [KEYSYM.Print, 'PrintScreen'],
  [KEYSYM.ScrollLock, 'ScrollLock'],
  [KEYSYM.Pause, 'Pause'],
  [KEYSYM.Insert, 'Insert'],
  [KEYSYM.Home, 'Home'],
  [KEYSYM.PageUp, 'PageUp'],
  [KEYSYM.Delete, 'Delete'],
  [KEYSYM.End, 'End'],
  [KEYSYM.PageDown, 'PageDown'],
  [KEYSYM.Up, 'ArrowUp'],
  [KEYSYM.Left, 'ArrowLeft'],
  [KEYSYM.Down, 'ArrowDown'],
  [KEYSYM.Right, 'ArrowRight'],
  [KEYSYM.NumLock, 'NumLock'],
  [KEYSYM.KpDivide, 'NumpadDivide'],
  [KEYSYM.KpMultiply, 'NumpadMultiply'],
  [KEYSYM.KpSubtract, 'NumpadSubtract'],
  [KEYSYM.KpAdd, 'NumpadAdd'],
  [KEYSYM.KpEnter, 'NumpadEnter'],
  [KEYSYM.KpDecimal, 'NumpadDecimal']
]
for (const [keysym, code] of CON_NOMBRE) registrar(keysym, code)

// --- Funciones y pad numérico -----------------------------------------------
for (let n = 1; n <= 12; n++) registrar(F_KEYSYM(n), `F${n}`)
for (let n = 0; n <= 9; n++) registrar(KP_DIGIT(n), `Numpad${n}`)

/**
 * Traduce un keysym a su scancode, o `null` si no está mapeado.
 *
 * Devolver `null` en vez de un scancode inventado es deliberado: mandar el
 * scancode equivocado escribe **otra letra** adentro de la VM, y eso es peor que
 * no escribir nada, porque parece que anduvo.
 */
export function scancodeDe (keysym: number): number | null {
  const code = CODIGO_POR_KEYSYM.get(keysym)
  if (!code) return null
  const scancode = (code_to_scancode as Record<string, number>)[code]
  return typeof scancode === 'number' ? scancode : null
}

/** Solo para los tests: qué `code` le corresponde a un keysym. */
export function codeDe (keysym: number): string | undefined {
  return CODIGO_POR_KEYSYM.get(keysym)
}

/**
 * El objeto que el teclado en pantalla usa como destino.
 *
 * Es un adaptador delgado a propósito: toda la lógica de modificadores, teclas
 * trabadas y repetición vive en `OnScreenKeyboard`, que no cambió. Acá solo se
 * traduce y se manda.
 */
export function crearTargetDeTeclado (spiceConn: {
  inputs?: { state?: string }
  sendKeyScancode?: (scancode: number, down: boolean) => void
  sendCtrlAltDel?: () => void
}): KeyboardTarget {
  return {
    sendKey (keysym: number, _code: string | null, down = true) {
      // Una tecla sin traducción no puede llegar acá: `spiceTarget.test.ts`
      // recorre la distribución que se dibuja y falla si alguna quedó sin
      // scancode. Si igual pasara, no hacer nada es mejor que mandar el
      // scancode equivocado, que escribiría OTRA letra adentro de la VM.
      const scancode = scancodeDe(keysym)
      if (scancode == null) return
      spiceConn.sendKeyScancode?.(scancode, down)
    },
    sendCtrlAltDel () {
      spiceConn.sendCtrlAltDel?.()
    }
  }
}
