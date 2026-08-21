/**
 * Distribucion fisica de un teclado ANSI de 104 teclas (US).
 *
 * Se describe como datos y no como JSX porque lo que hace que un teclado en
 * pantalla se sienta real no son los rotulos sino los ANCHOS: Tab mide 1.5
 * teclas, Caps 1.75, Shift izquierdo 2.25, la barra 6.25. Con esos numeros cada
 * fila suma exactamente 15u, y por eso las filas quedan alineadas solas sin
 * calcular una sola posicion a mano.
 *
 * El render usa esos anchos como `flex-grow`, asi que el teclado escala con el
 * ancho de la ventana manteniendo las proporciones reales.
 */

/**
 * Keysyms X11. Es el alfabeto con el que trabaja este teclado; la traduccion a
 * los scancodes que mueve la consola la hace `spiceTarget.ts`.
 */
export const KEYSYM = {
  Escape: 0xff1b,
  Tab: 0xff09,
  CapsLock: 0xffe5,
  Return: 0xff0d,
  BackSpace: 0xff08,
  ShiftL: 0xffe1,
  ShiftR: 0xffe2,
  CtrlL: 0xffe3,
  CtrlR: 0xffe4,
  AltL: 0xffe9,
  AltR: 0xffea,
  SuperL: 0xffeb,
  SuperR: 0xffec,
  Menu: 0xff67,
  Space: 0x0020,
  Print: 0xff61,
  ScrollLock: 0xff14,
  Pause: 0xff13,
  Insert: 0xff63,
  Home: 0xff50,
  PageUp: 0xff55,
  Delete: 0xffff,
  End: 0xff57,
  PageDown: 0xff56,
  Up: 0xff52,
  Left: 0xff51,
  Down: 0xff54,
  Right: 0xff53,
  NumLock: 0xff7f,
  KpDivide: 0xffaf,
  KpMultiply: 0xffaa,
  KpSubtract: 0xffad,
  KpAdd: 0xffab,
  KpEnter: 0xff8d,
  KpDecimal: 0xffae,
  Kp0: 0xffb0
} as const

export const F_KEYSYM = (n: number) => 0xffbe + (n - 1)
export const KP_DIGIT = (n: number) => KEYSYM.Kp0 + n

export type ModifierId = 'ctrl' | 'alt' | 'shift' | 'super'

export interface KeyDef {
  /** Identificador unico: hace de `key` de React y de marca para el flash de pulsado. */
  id: string
  /** Ancho en unidades de tecla (1u = una tecla alfanumerica). */
  w?: number
  /** Leyenda principal (la que se obtiene sin Shift). */
  label: string
  /** Leyenda secundaria, arriba a la izquierda: lo que sale con Shift. */
  shiftLabel?: string
  /** Keysym sin Shift. */
  keysym: number
  /** Keysym con Shift, cuando difiere del anterior. */
  shiftKeysym?: number
  /** Si la tecla es un modificador, cual. Estas no "se escriben": se arman. */
  mod?: ModifierId
  /** Hueco invisible para alinear filas (el espacio entre Esc y F1, etc.). */
  spacer?: boolean
  /** Rotulo mas chico: las teclas con texto largo (Bloq Mayús) no entran. */
  small?: boolean
  /** Texto de ayuda al pasar el mouse. */
  title?: string
}

const gap = (id: string, w: number): KeyDef =>
  ({ id, w, label: '', keysym: 0, spacer: true })

/** Tecla de caracter con doble leyenda: `1` sin Shift, `!` con Shift. */
const ch = (plain: string, shifted: string, extra: Partial<KeyDef> = {}): KeyDef => ({
  id: `ch-${plain}`,
  label: plain,
  shiftLabel: shifted,
  keysym: plain.codePointAt(0)!,
  shiftKeysym: shifted.codePointAt(0)!,
  ...extra
})

/**
 * Letra. Se rotula en mayuscula como en un teclado fisico, pero el keysym sin
 * Shift es el de la minuscula: mandar 0x41 ('A') pelado hace que QEMU emita el
 * scancode de 'a' igual, y el caso lo decide el estado de Shift dentro del
 * huesped (ver la nota de sendText en OnScreenKeyboard).
 */
const ltr = (c: string): KeyDef => ({
  id: `ltr-${c}`,
  label: c.toUpperCase(),
  keysym: c.codePointAt(0)!,
  shiftKeysym: c.toUpperCase().codePointAt(0)!
})

// --- Bloque principal: 6 filas de 15u exactas -------------------------------

export const MAIN_ROWS: KeyDef[][] = [
  [
    { id: 'esc', label: 'Esc', keysym: KEYSYM.Escape, small: true },
    gap('g-f1', 1),
    ...[1, 2, 3, 4].map((n) => ({ id: `f${n}`, label: `F${n}`, keysym: F_KEYSYM(n), small: true })),
    gap('g-f5', 0.5),
    ...[5, 6, 7, 8].map((n) => ({ id: `f${n}`, label: `F${n}`, keysym: F_KEYSYM(n), small: true })),
    gap('g-f9', 0.5),
    ...[9, 10, 11, 12].map((n) => ({ id: `f${n}`, label: `F${n}`, keysym: F_KEYSYM(n), small: true }))
  ],
  [
    ch('`', '~'), ch('1', '!'), ch('2', '@'), ch('3', '#'), ch('4', '$'), ch('5', '%'),
    ch('6', '^'), ch('7', '&'), ch('8', '*'), ch('9', '('), ch('0', ')'),
    ch('-', '_'), ch('=', '+'),
    { id: 'bksp', w: 2, label: '⌫', keysym: KEYSYM.BackSpace, title: 'Retroceso' }
  ],
  [
    { id: 'tab', w: 1.5, label: 'Tab', keysym: KEYSYM.Tab, small: true },
    ...'qwertyuiop'.split('').map(ltr),
    ch('[', '{'), ch(']', '}'),
    ch('\\', '|', { w: 1.5 })
  ],
  [
    { id: 'caps', w: 1.75, label: 'console.key.bloqmays', keysym: KEYSYM.CapsLock, small: true, title: 'console.key.bloqmays' },
    ...'asdfghjkl'.split('').map(ltr),
    ch(';', ':'), ch("'", '"'),
    { id: 'enter', w: 2.25, label: '⏎ Intro', keysym: KEYSYM.Return, small: true, title: 'Enter' }
  ],
  [
    { id: 'lshift', w: 2.25, label: '⇧ Shift', keysym: KEYSYM.ShiftL, mod: 'shift', small: true },
    ...'zxcvbnm'.split('').map(ltr),
    ch(',', '<'), ch('.', '>'), ch('/', '?'),
    { id: 'rshift', w: 2.75, label: '⇧ Shift', keysym: KEYSYM.ShiftR, mod: 'shift', small: true }
  ],
  [
    { id: 'lctrl', w: 1.25, label: 'Ctrl', keysym: KEYSYM.CtrlL, mod: 'ctrl', small: true },
    { id: 'lsuper', w: 1.25, label: '⊞', keysym: KEYSYM.SuperL, mod: 'super', title: 'Tecla Windows' },
    { id: 'lalt', w: 1.25, label: 'Alt', keysym: KEYSYM.AltL, mod: 'alt', small: true },
    { id: 'space', w: 6.25, label: '', keysym: KEYSYM.Space, title: 'Barra espaciadora' },
    { id: 'ralt', w: 1.25, label: 'Alt Gr', keysym: KEYSYM.AltR, mod: 'alt', small: true },
    { id: 'rsuper', w: 1.25, label: '⊞', keysym: KEYSYM.SuperR, mod: 'super', title: 'Tecla Windows' },
    { id: 'menu', w: 1.25, label: '☰', keysym: KEYSYM.Menu, title: 'Menú contextual' },
    { id: 'rctrl', w: 1.25, label: 'Ctrl', keysym: KEYSYM.CtrlR, mod: 'ctrl', small: true }
  ]
]

// --- Clusters de la derecha: 6 filas de 3u ----------------------------------

/** `null` = celda vacia de la grilla (el hueco de la fila 4 del clusterde edicion). */
export const NAV_GRID: (KeyDef | null)[] = [
  { id: 'prtsc', label: 'ImpPnt', keysym: KEYSYM.Print, small: true, title: 'Impr Pant' },
  { id: 'scroll', label: 'BloqDespl', keysym: KEYSYM.ScrollLock, small: true, title: 'Bloq Despl' },
  { id: 'pause', label: 'Pausa', keysym: KEYSYM.Pause, small: true },

  { id: 'ins', label: 'Insert', keysym: KEYSYM.Insert, small: true },
  { id: 'home', label: 'console.key.inicio', keysym: KEYSYM.Home, small: true },
  { id: 'pgup', label: 'console.key.repg', keysym: KEYSYM.PageUp, small: true },

  { id: 'del', label: 'console.key.supr', keysym: KEYSYM.Delete, small: true },
  { id: 'end', label: 'console.key.fin', keysym: KEYSYM.End, small: true },
  { id: 'pgdn', label: 'console.key.avpg', keysym: KEYSYM.PageDown, small: true },

  null, null, null,
  null, { id: 'up', label: '↑', keysym: KEYSYM.Up }, null,
  { id: 'left', label: '←', keysym: KEYSYM.Left },
  { id: 'down', label: '↓', keysym: KEYSYM.Down },
  { id: 'right', label: '→', keysym: KEYSYM.Right }
]

// --- Pad numerico: grilla de 4u con dos teclas de doble alto ----------------

export interface NumpadCell {
  key: KeyDef
  /** Filas que ocupa (`+` e `Intro` del pad miden dos). */
  rowSpan?: number
  /** Columnas que ocupa (el `0` mide dos). */
  colSpan?: number
}

export const NUMPAD_CELLS: NumpadCell[] = [
  { key: { id: 'numlock', label: 'Bloq Num', keysym: KEYSYM.NumLock, small: true } },
  { key: { id: 'kpdiv', label: '/', keysym: KEYSYM.KpDivide } },
  { key: { id: 'kpmul', label: '*', keysym: KEYSYM.KpMultiply } },
  { key: { id: 'kpsub', label: '−', keysym: KEYSYM.KpSubtract } },

  { key: { id: 'kp7', label: '7', keysym: KP_DIGIT(7) } },
  { key: { id: 'kp8', label: '8', keysym: KP_DIGIT(8) } },
  { key: { id: 'kp9', label: '9', keysym: KP_DIGIT(9) } },
  { key: { id: 'kpadd', label: '+', keysym: KEYSYM.KpAdd }, rowSpan: 2 },

  { key: { id: 'kp4', label: '4', keysym: KP_DIGIT(4) } },
  { key: { id: 'kp5', label: '5', keysym: KP_DIGIT(5) } },
  { key: { id: 'kp6', label: '6', keysym: KP_DIGIT(6) } },

  { key: { id: 'kp1', label: '1', keysym: KP_DIGIT(1) } },
  { key: { id: 'kp2', label: '2', keysym: KP_DIGIT(2) } },
  { key: { id: 'kp3', label: '3', keysym: KP_DIGIT(3) } },
  { key: { id: 'kpenter', label: '⏎', keysym: KEYSYM.KpEnter }, rowSpan: 2 },

  { key: { id: 'kp0', label: '0', keysym: KP_DIGIT(0) }, colSpan: 2 },
  { key: { id: 'kpdec', label: '.', keysym: KEYSYM.KpDecimal } }
]

/** Simbolos que en un teclado US se obtienen con Shift (los usa `sendText`). */
export const SHIFTED_SYMBOLS = new Set('~!@#$%^&*()_+{}|:"<>?')

/** True si el caracter requiere Shift para escribirse en un teclado US. */
export function needsShift (c: string): boolean {
  return (c >= 'A' && c <= 'Z') || SHIFTED_SYMBOLS.has(c)
}
