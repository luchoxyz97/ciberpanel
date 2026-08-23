#!/usr/bin/env node
/**
 * Genera el arte de la cara del cliente.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ SE GENERA Y NO SE DESCARGA
 * ------------------------------------------------------------------------
 *
 * Todo lo que sale de acá es geometría: rejillas, resplandores, grano, líneas
 * de barrido. Dibujarlo con código en vez de bajarlo de algún lado tiene tres
 * ventajas concretas y ninguna desventaja:
 *
 *   1. Se puede REGENERAR. Cambiar el celeste del ciber es cambiar una
 *      constante acá y volver a correr esto, no salir a buscar de nuevo diez
 *      archivos y volver a recortarlos.
 *   2. Pesan lo que tienen que pesar. Un resplandor radial de 512×512 en PNG con
 *      canal alfa son unos 20 KB; el mismo efecto sacado de un banco de imágenes
 *      viene en un JPEG de 400 KB con un fondo que no sirve.
 *   3. No hay licencia que revisar.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ UN CODIFICADOR PNG A MANO
 * ------------------------------------------------------------------------
 *
 * Porque no hace falta más. Un PNG es la firma, tres bloques y un CRC; el que
 * comprime es `zlib`, que viene con Node. La alternativa era agregarle al
 * proyecto una dependencia de imágenes —o instalarle ImageMagick al host— para
 * escribir cuatro archivos que se generan una vez.
 *
 *   node scripts/generar-arte.mjs
 */

import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const AQUI = dirname(fileURLToPath(import.meta.url))
const DESTINO = join(AQUI, '..', 'public', 'arte')

/* ==========================================================================
 * El codificador PNG
 * ========================================================================== */

/** La tabla del CRC-32 que exige el formato. Se calcula una vez. */
const TABLA_CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()

function crc32 (buf) {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) c = TABLA_CRC[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}

/** Un bloque PNG: longitud, tipo, datos y CRC de (tipo + datos). */
function bloque (tipo, datos) {
  const largo = Buffer.alloc(4)
  largo.writeUInt32BE(datos.length)
  const cuerpo = Buffer.concat([Buffer.from(tipo, 'ascii'), datos])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(cuerpo))
  return Buffer.concat([largo, cuerpo, crc])
}

/**
 * Arma un PNG RGBA de 8 bits.
 *
 * El filtro por línea va en 0 («ninguno») a propósito. Los filtros de PNG
 * existen para que la compresión encuentre patrones en fotos; lo de acá son
 * degradés suaves, donde `zlib` en nivel 9 ya llega solo y elegir filtro por
 * línea costaría código para ahorrar kilobytes que no molestan a nadie.
 */
function png (ancho, alto, pixeles) {
  const crudo = Buffer.alloc(alto * (1 + ancho * 4))
  for (let y = 0; y < alto; y++) {
    const destino = y * (1 + ancho * 4)
    crudo[destino] = 0
    pixeles.copy(crudo, destino + 1, y * ancho * 4, (y + 1) * ancho * 4)
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(ancho, 0)
  ihdr.writeUInt32BE(alto, 4)
  ihdr[8] = 8    // bits por canal
  ihdr[9] = 6    // color RGBA
  ihdr[10] = 0   // compresion: deflate, la unica que define el formato
  ihdr[11] = 0   // filtrado: el metodo estandar
  ihdr[12] = 0   // sin entrelazado

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    bloque('IHDR', ihdr),
    bloque('IDAT', deflateSync(crudo, { level: 9 })),
    bloque('IEND', Buffer.alloc(0))
  ])
}

/** Un lienzo RGBA con las operaciones de dibujo que hacen falta. */
function lienzo (ancho, alto) {
  const px = Buffer.alloc(ancho * alto * 4)
  return {
    ancho,
    alto,
    px,
    /** Mezcla un color sobre el pixel que ya esta (composicion «source-over»). */
    mezclar (x, y, [r, g, b], a) {
      if (a <= 0 || x < 0 || y < 0 || x >= ancho || y >= alto) return
      const i = (y * ancho + x) * 4
      const aDestino = px[i + 3] / 255
      const aFinal = a + aDestino * (1 - a)
      if (aFinal <= 0) return
      px[i]     = Math.round((r * a + px[i]     * aDestino * (1 - a)) / aFinal)
      px[i + 1] = Math.round((g * a + px[i + 1] * aDestino * (1 - a)) / aFinal)
      px[i + 2] = Math.round((b * a + px[i + 2] * aDestino * (1 - a)) / aFinal)
      px[i + 3] = Math.round(aFinal * 255)
    },
    guardar (nombre) {
      mkdirSync(DESTINO, { recursive: true })
      const datos = png(ancho, alto, px)
      writeFileSync(join(DESTINO, nombre), datos)
      const hash = createHash('sha256').update(datos).digest('hex').slice(0, 8)
      console.log(`  ${nombre.padEnd(24)} ${String(ancho).padStart(4)}×${String(alto).padEnd(4)}  ${(datos.length / 1024).toFixed(1).padStart(6)} KB  ${hash}`)
    }
  }
}

/* ==========================================================================
 * La paleta
 * ========================================================================== */

const CIAN     = [56, 232, 255]
const MAGENTA  = [255, 74, 189]
const VIOLETA  = [149, 108, 255]
const AMBAR    = [255, 176, 74]

/* ==========================================================================
 * Las piezas
 * ========================================================================== */

/**
 * La rejilla de neón, en baldosa.
 *
 * Se repite con `background-repeat`, así que las líneas van pegadas al borde
 * superior e izquierdo: si estuvieran centradas, cada repetición dejaría una
 * costura visible justo en el medio de la baldosa.
 */
function rejilla () {
  const L = 64
  const c = lienzo(L, L)
  for (let i = 0; i < L; i++) {
    // Cada línea lleva un halo de un píxel a cada lado. Sin él, sobre una
    // pantalla de alta densidad la línea desaparece y la rejilla se ve sucia
    // en vez de tenue.
    c.mezclar(i, 0, CIAN, 0.20)
    c.mezclar(0, i, CIAN, 0.20)
    c.mezclar(i, 1, CIAN, 0.05)
    c.mezclar(1, i, CIAN, 0.05)
  }
  c.guardar('rejilla.png')
}

/**
 * Grano fino, en baldosa.
 *
 * No es decoración: es lo que salva a los degradés grandes del BANDEADO. Un
 * degradé de 1000 px entre dos azules oscuros sólo tiene unos pocos valores
 * disponibles y se ve como escalones; un grano de ±3 niveles rompe el escalón y
 * el ojo lee un degradé continuo. Es el mismo truco del cine.
 *
 * El azar va con semilla fija para que dos corridas den el mismo archivo y el
 * repositorio no cambie porque sí.
 */
function grano () {
  const L = 128
  const c = lienzo(L, L)
  let semilla = 0x1BADB002
  const siguiente = () => {
    // Xorshift32: alcanza de sobra para ruido y es reproducible sin
    // depender de la implementación de `Math.random` de cada versión de Node.
    semilla ^= semilla << 13; semilla >>>= 0
    semilla ^= semilla >>> 17
    semilla ^= semilla << 5;  semilla >>>= 0
    return semilla / 0xFFFFFFFF
  }
  for (let y = 0; y < L; y++) {
    for (let x = 0; x < L; x++) {
      const v = siguiente()
      if (v < 0.5) c.mezclar(x, y, [255, 255, 255], v * 0.05)
      else c.mezclar(x, y, [0, 0, 0], (v - 0.5) * 0.06)
    }
  }
  c.guardar('grano.png')
}

/**
 * Un resplandor radial.
 *
 * La caída es `(1 - d)^3` y no lineal: un degradé radial lineal se ve como un
 * disco con borde: el ojo detecta la discontinuidad de la DERIVADA en el borde
 * aunque el valor llegue a cero. Al cubo, la derivada también llega a cero y el
 * resplandor se funde con el fondo sin dejar contorno.
 */
function resplandor (nombre, color, opacidad = 0.85) {
  const L = 512
  const c = lienzo(L, L)
  const centro = (L - 1) / 2
  for (let y = 0; y < L; y++) {
    for (let x = 0; x < L; x++) {
      const dx = (x - centro) / centro
      const dy = (y - centro) / centro
      const d = Math.sqrt(dx * dx + dy * dy)
      if (d >= 1) continue
      const caida = (1 - d) ** 3
      c.mezclar(x, y, color, caida * opacidad)
    }
  }
  c.guardar(nombre)
}

/**
 * Las líneas de barrido de un monitor viejo, en baldosa de 1×3.
 *
 * Muy sutiles a propósito. El efecto tiene que sentirse, no verse: con más
 * contraste el texto chico pierde legibilidad, que es exactamente lo que no se
 * puede negociar en la pantalla donde el cliente lee su contraseña.
 */
function barrido () {
  const c = lienzo(1, 3)
  c.mezclar(0, 0, [0, 0, 0], 0.05)
  c.guardar('barrido.png')
}

/**
 * El horizonte: una banda de degradé que se estira a lo ancho de la página.
 *
 * De 2 px de ancho y no de 1 porque hay navegadores que redondean para adentro
 * al escalar una imagen de un solo píxel y dejan una columna transparente.
 */
function horizonte () {
  const alto = 360
  const c = lienzo(2, alto)
  for (let y = 0; y < alto; y++) {
    const t = y / (alto - 1)
    // Violeta arriba, magenta al medio, y se apaga hacia abajo.
    const mezcla = t < 0.5
      ? VIOLETA.map((v, i) => v + (MAGENTA[i] - v) * (t / 0.5))
      : MAGENTA.map((v, i) => v + (CIAN[i] - v) * ((t - 0.5) / 0.5))
    const a = 0.55 * (1 - t) ** 1.6
    c.mezclar(0, y, mezcla.map(Math.round), a)
    c.mezclar(1, y, mezcla.map(Math.round), a)
  }
  c.guardar('horizonte.png')
}

console.log('\nGenerando el arte de la cara del cliente:\n')
rejilla()
grano()
barrido()
horizonte()
resplandor('resplandor-cian.png', CIAN)
resplandor('resplandor-magenta.png', MAGENTA)
resplandor('resplandor-violeta.png', VIOLETA)
resplandor('resplandor-ambar.png', AMBAR, 0.7)
console.log('')
