#!/usr/bin/env node
/**
 * Revisión de los catálogos de textos.
 *
 * Existía sólo como promesa: el docblock de `src/i18n/locales/es/index.ts`
 * manda correr este archivo desde que los catálogos se partieron por dominio, y
 * el archivo nunca se escribió. Se escribió el día que un ítem del menú salió a
 * producción mostrando `common.nav.vpc` en vez de «Redes internas» — la clave
 * estaba usada en el código y no existía en ningún catálogo, y nada lo dijo:
 * `resolver()` **nunca lanza** (devuelve la clave, que es lo correcto en
 * ejecución) y `tsc` no mira adentro de un string.
 *
 * Tres controles, en orden de qué tan silenciosa es la falla que evitan:
 *
 *   1. CLAVES USADAS QUE NO EXISTEN. La de arriba. Se ve en pantalla y sólo si
 *      alguien pasa por esa pantalla.
 *   2. PARIDAD es/en. Una clave que falta en inglés cae al español por la cadena
 *      de respaldo, así que la pantalla se ve bien y queda mezclada.
 *   3. CLAVES DUPLICADAS entre archivos del mismo idioma. El catálogo se arma
 *      con un spread: si dos archivos definen la misma clave **gana el último y
 *      en silencio**, sin importar cuál era la buena.
 *
 * Uso:  node scripts/i18n-check.mjs        (sale con 1 si encuentra algo)
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..')
const LOCALES = join(RAIZ, 'src', 'i18n', 'locales')
const SRC = join(RAIZ, 'src')
const BASE = 'es'

const problemas = []

/** Los archivos .json de un idioma, con sus claves. */
function catalogoDe (locale) {
  const dir = join(LOCALES, locale)
  const porArchivo = new Map()
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    porArchivo.set(f, JSON.parse(readFileSync(join(dir, f), 'utf8')))
  }
  return porArchivo
}

/** Todas las claves de un idioma, y las que aparecen en más de un archivo. */
function aplanar (porArchivo) {
  const claves = new Map() // clave -> [archivos]
  for (const [archivo, obj] of porArchivo) {
    for (const clave of Object.keys(obj)) {
      if (!claves.has(clave)) claves.set(clave, [])
      claves.get(clave).push(archivo)
    }
  }
  return claves
}

const idiomas = readdirSync(LOCALES).filter((d) => statSync(join(LOCALES, d)).isDirectory())
const porIdioma = new Map(idiomas.map((l) => [l, aplanar(catalogoDe(l))]))

// --- 3. Duplicadas dentro de un idioma --------------------------------------
for (const [locale, claves] of porIdioma) {
  for (const [clave, archivos] of claves) {
    if (archivos.length > 1) {
      problemas.push(`[${locale}] "${clave}" está definida en ${archivos.join(' y ')}: al fusionar gana ${archivos[archivos.length - 1]} y la otra se pierde en silencio`)
    }
  }
}

// --- 2. Paridad contra el idioma base ---------------------------------------
const base = porIdioma.get(BASE)
if (!base) throw new Error(`No existe el catálogo base "${BASE}"`)
for (const [locale, claves] of porIdioma) {
  if (locale === BASE) continue
  for (const clave of base.keys()) {
    if (!claves.has(clave)) problemas.push(`[${locale}] falta "${clave}" (está en ${BASE})`)
  }
  for (const clave of claves.keys()) {
    if (!base.has(clave)) problemas.push(`[${BASE}] falta "${clave}" (está en ${locale})`)
  }
}

// --- 1. Claves usadas en el código que no existen ---------------------------
//
// Sólo se miran los literales que van A DONDE se traduce: `t('...')`, el `k` de
// `<Trans>`, y las props que por convención llevan una clave (`label`, `*Key`).
//
// El primer intento fue más ancho —cualquier literal con forma de clave— y no
// servía: los slugs de permisos (`users.read`, `vms.delete.own`) comparten
// prefijo con los espacios de nombres del catálogo, así que salían 29 avisos y
// ninguno era real. Una herramienta que grita de más se termina ignorando, que
// es peor que no tenerla.
// Los prefijos que el catálogo conoce (`common`, `common.nav`, `vms.detail`…).
// Sirven para descartar de entrada lo que ni siquiera pretende ser una clave.
const prefijos = new Set()
for (const clave of base.keys()) {
  const partes = clave.split('.')
  for (let i = 1; i < partes.length; i++) prefijos.add(partes.slice(0, i).join('.'))
}

const PATRONES = [
  /\bt\(\s*['"]([^'"]+)['"]/g,           // t('clave')
  /\bk=\{?\s*['"]([^'"]+)['"]/g,         // <Trans k="clave">
  /\b(?:label|[A-Za-z]*Key)\s*[:=]\s*\{?\s*['"]([^'"]+)['"]/g
]

function fuentes (dir) {
  return readdirSync(dir).flatMap((e) => {
    const completo = join(dir, e)
    if (statSync(completo).isDirectory()) return e === 'locales' ? [] : fuentes(completo)
    return /\.(ts|tsx)$/.test(e) ? [completo] : []
  })
}

const usadas = new Map() // clave -> archivo:linea
for (const archivo of fuentes(SRC)) {
  const lineas = readFileSync(archivo, 'utf8').split('\n')
  lineas.forEach((linea, i) => {
    // Los comentarios citan claves de ejemplo a propósito.
    const limpia = linea.replace(/\/\/.*$/, '')
    if (/^\s*\*/.test(linea)) return
    for (const re of PATRONES) {
      re.lastIndex = 0
      for (const m of limpia.matchAll(re)) {
        const clave = m[1]
        // `label` también rotula cosas que no son claves (una columna, un
        // gráfico). Se exige forma de clave y un prefijo que el catálogo
        // conozca: sin eso no hay nada que comprobar.
        if (!/^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9_]+)+$/.test(clave)) continue
        if (!prefijos.has(clave.split('.').slice(0, -1).join('.'))) continue
        if (!usadas.has(clave)) usadas.set(clave, `${basename(archivo)}:${i + 1}`)
      }
    }
  })
}

for (const [clave, donde] of usadas) {
  // Las plurales se escriben `_one` / `_other` en el catálogo y se usan sin
  // sufijo: la clave pelada no existe y eso es correcto.
  if (base.has(clave) || base.has(`${clave}_one`) || base.has(`${clave}_other`)) continue
  problemas.push(`[código] "${clave}" se usa en ${donde} y no existe en ningún catálogo: la pantalla va a mostrar la clave`)
}

if (problemas.length) {
  console.error(`${problemas.length} problema(s) en los catálogos:\n`)
  for (const p of problemas) console.error(`  - ${p}`)
  process.exit(1)
}
console.log(`Catálogos OK: ${base.size} claves en «${BASE}», ${idiomas.length} idioma(s), ${usadas.size} usos verificados en el código.`)
