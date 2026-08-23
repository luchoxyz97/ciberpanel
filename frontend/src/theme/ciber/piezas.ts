/**
 * La piel de la cara del cliente.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ NO ES UN TEMA MÁS DEL CATÁLOGO
 * ------------------------------------------------------------------------
 *
 * El panel tiene siete temas y el usuario elige. Esto no es uno de ellos, y no
 * podría serlo: un tema de MUI define colores, y lo de acá es una ESCENOGRAFÍA
 * —una ciudad de fondo, resplandores, vidrio, neón— que además tiene que verse
 * igual para todo el mundo. Es la cara del negocio; no se configura, igual que
 * no se configura la vidriera de un local.
 *
 * Y va aparte del panel de administración a propósito. Ahí adentro alguien
 * trabaja: mira tablas, compara números y necesita que nada le compita con el
 * dato. Acá afuera alguien decide si compra. Son dos productos con dos trabajos
 * distintos, y hacerlos parecer el mismo perjudica a los dos.
 *
 * ------------------------------------------------------------------------
 * LOS VALORES SON LITERALES, NO SALEN DEL TEMA
 * ------------------------------------------------------------------------
 *
 * `theme.palette.*` cambia con el tema que el administrador tenga puesto, y
 * estas pantallas las ve un cliente que no eligió nada. Si el vidrio saliera de
 * `background.paper`, la misma pantalla se vería de siete maneras distintas
 * según quién la mire.
 */

/** La paleta. Un solo lugar donde cambiar el color del ciber. */
export const NEON = {
  cian: '#38E8FF',
  magenta: '#FF4ABD',
  violeta: '#956CFF',
  ambar: '#FFB04A',
  verde: '#4ADE80',
  rojo: '#FF5C6E'
} as const

export const TINTA = {
  fondo: '#05070F',
  panel: 'rgba(11, 17, 32, 0.72)',
  panelSolido: '#0B1120',
  borde: 'rgba(140, 190, 255, 0.14)',
  bordeVivo: 'rgba(56, 232, 255, 0.42)',
  texto: '#E6EEFF',
  textoTenue: '#8FA3C6'
} as const

export type ColorNeon = keyof typeof NEON

/** Un color hexadecimal con alfa, para no arrastrar `alpha()` de MUI acá. */
export function hexA (hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

/* -------------------------------------------------------------------------
 * El vidrio
 *
 * Tres capas y cada una hace falta:
 *
 *   1. `backdrop-filter: blur()` — es lo que convierte la ciudad de atrás en
 *      color en vez de en ruido. Sin esto el texto queda sobre neones y no se
 *      lee; con esto, el fondo aporta ambiente y nada más.
 *   2. Un borde de un píxel muy tenue — le da canto al panel. Sin canto, el
 *      vidrio flota sin apoyarse en ningún lado.
 *   3. Un `inset` claro arriba — simula la luz que pega en el canto superior de
 *      una lámina. Es el detalle que separa «un rectángulo semitransparente» de
 *      «vidrio».
 * ---------------------------------------------------------------------- */

export function vidrio (opciones: { borde?: ColorNeon, alto?: boolean } = {}) {
  const acento = opciones.borde ? NEON[opciones.borde] : null
  return {
    position: 'relative' as const,
    background: TINTA.panel,
    backdropFilter: 'blur(18px) saturate(140%)',
    WebkitBackdropFilter: 'blur(18px) saturate(140%)',
    border: `1px solid ${acento ? hexA(acento, 0.34) : TINTA.borde}`,
    borderRadius: 3,
    boxShadow: [
      'inset 0 1px 0 rgba(255,255,255,0.07)',
      opciones.alto ? '0 24px 60px -20px rgba(0,0,0,0.85)' : '0 12px 32px -14px rgba(0,0,0,0.7)',
      acento ? `0 0 0 1px ${hexA(acento, 0.10)}, 0 0 34px -12px ${hexA(acento, 0.75)}` : ''
    ].filter(Boolean).join(', '),
    color: TINTA.texto
  }
}

/* -------------------------------------------------------------------------
 * El botón de neón
 *
 * El resplandor va en `box-shadow` y no en `filter: drop-shadow`: `filter` crea
 * una capa de composición por elemento, y en una pantalla con ocho botones eso
 * son ocho capas que el navegador vuelve a componer en cada cuadro. Sobre la
 * consola remota —que ya está mandando pantalla— eso se nota.
 * ---------------------------------------------------------------------- */

export function neon (color: ColorNeon, opciones: { relleno?: boolean } = {}) {
  const c = NEON[color]
  if (opciones.relleno) {
    return {
      background: `linear-gradient(180deg, ${hexA(c, 0.96)}, ${hexA(c, 0.72)})`,
      color: '#04070E',
      fontWeight: 800,
      letterSpacing: '.02em',
      border: `1px solid ${hexA(c, 0.9)}`,
      boxShadow: `0 0 24px -6px ${hexA(c, 0.8)}, inset 0 1px 0 rgba(255,255,255,.45)`,
      '&:hover': {
        background: `linear-gradient(180deg, ${c}, ${hexA(c, 0.85)})`,
        boxShadow: `0 0 34px -4px ${hexA(c, 0.95)}, inset 0 1px 0 rgba(255,255,255,.55)`
      }
    }
  }
  return {
    color: c,
    fontWeight: 700,
    border: `1px solid ${hexA(c, 0.45)}`,
    background: hexA(c, 0.06),
    boxShadow: `0 0 18px -10px ${hexA(c, 0.9)}`,
    '&:hover': {
      background: hexA(c, 0.14),
      border: `1px solid ${hexA(c, 0.8)}`,
      boxShadow: `0 0 26px -8px ${hexA(c, 1)}`
    }
  }
}

/** Texto con el resplandor apenas insinuado. Para números grandes y títulos. */
export function textoNeon (color: ColorNeon) {
  const c = NEON[color]
  return { color: c, textShadow: `0 0 24px ${hexA(c, 0.55)}` }
}
