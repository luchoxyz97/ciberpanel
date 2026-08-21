'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

/**
 * Que `docs/api.md` diga lo que la API hace.
 *
 * ------------------------------------------------------------------------
 * POR QUE UN TEST Y NO BUENA VOLUNTAD
 * ------------------------------------------------------------------------
 *
 * La documentacion se desincroniza sola: nadie borra un renglon de un `.md` al
 * borrar una ruta, y nadie agrega uno al agregarla. Este repo ya tenia un
 * `openapi.yaml` con un aviso arriba que decia "DESACTUALIZADO, no le creas" ---
 * que es la forma educada de decir que la documentacion se murio.
 *
 * Media spec al dia y media mintiendo es peor que ninguna: la parte que miente
 * no se distingue de la que no, asi que hay que verificar TODO contra el codigo
 * y en ese punto la spec no sirvio para nada.
 *
 * Este test la mantiene viva. Se rompe cuando alguien agrega, borra o renombra
 * una ruta y no toca el `.md`, que es exactamente el momento en que hay que
 * acordarse.
 *
 * ------------------------------------------------------------------------
 * COMO LEE CADA LADO
 * ------------------------------------------------------------------------
 *
 * Del CODIGO: los `router.<verbo>('<ruta>')` de cada archivo de `src/routes`,
 * con el prefijo con el que `app.js` lo monta --- que tambien se lee de `app.js`,
 * para que mover un montaje no requiera tocar este archivo.
 *
 * Del DOC: los renglones de tabla con la forma `` `VERBO /ruta` ``.
 *
 * Se comparan **conjuntos de `VERBO /ruta`**. No se compara el permiso: eso lo
 * cuida `rbac.js` y compararlo aca obligaria a parsear expresiones de
 * JavaScript, que es donde este test empezaria a fallar por su cuenta.
 */

const RAIZ = path.join(__dirname, '..')
const RUTAS_DIR = path.join(RAIZ, 'src', 'routes')
const DOC = path.join(RAIZ, '..', 'docs', 'api.md')

/** Los prefijos, leidos de `app.js`: `app.use('/api/vms', require('./routes/vms'))`. */
function montajes () {
  const app = fs.readFileSync(path.join(RAIZ, 'src', 'app.js'), 'utf8')
  const mapa = {}
  for (const m of app.matchAll(/app\.use\(\s*'([^']+)'\s*,\s*require\('\.\/routes\/([^']+)'\)\s*\)/g)) {
    mapa[m[2]] = m[1]
  }
  return mapa
}

function rutasDelCodigo () {
  const mapa = montajes()
  const salida = new Set()
  for (const archivo of fs.readdirSync(RUTAS_DIR)) {
    const nombre = archivo.replace(/\.js$/, '')
    const prefijo = mapa[nombre]
    // Un archivo de rutas que `app.js` no monta no tiene endpoints que
    // documentar --- y si eso pasa, lo denuncia `rutasMontadas.test.js`.
    if (prefijo === undefined) continue
    const src = fs.readFileSync(path.join(RUTAS_DIR, archivo), 'utf8')
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']*)'/g)) {
      const ruta = (prefijo + m[2]).replace(/\/$/, '') || '/'
      salida.add(`${m[1].toUpperCase()} ${ruta.replace(/^\/api/, '')}`)
    }
  }
  return salida
}

function rutasDelDoc () {
  const doc = fs.readFileSync(DOC, 'utf8')
  const salida = new Set()
  // Solo los renglones de TABLA: el cuerpo del documento repite endpoints en
  // prosa para explicarlos, y contarlos ahi haria que un ejemplo cuente como
  // documentacion.
  for (const linea of doc.split('\n')) {
    if (!linea.startsWith('|')) continue
    const m = linea.match(/`(GET|POST|PUT|PATCH|DELETE) ([^`]+)`/)
    if (m) salida.add(`${m[1]} ${m[2].trim()}`)
  }
  return salida
}

test('docs/api.md documenta exactamente los endpoints que existen', () => {
  const codigo = rutasDelCodigo()
  const doc = rutasDelDoc()

  const sinDocumentar = [...codigo].filter((r) => !doc.has(r)).sort()
  const documentadasDeMas = [...doc].filter((r) => !codigo.has(r) && r !== 'GET /health').sort()

  assert.deepEqual(sinDocumentar, [],
    `existen y no están en docs/api.md:\n  ${sinDocumentar.join('\n  ')}`)
  assert.deepEqual(documentadasDeMas, [],
    `docs/api.md las documenta y NO existen:\n  ${documentadasDeMas.join('\n  ')}`)
})

test('el control del control: se leyeron rutas de los dos lados', () => {
  // Si un cambio de formato rompiera cualquiera de los dos parseos, los dos
  // conjuntos quedarian vacios y el test de arriba pasaria sin haber comparado
  // nada. Es la misma falla silenciosa que este archivo existe para no tener.
  assert.ok(rutasDelCodigo().size > 40, 'no se leyeron las rutas del código')
  assert.ok(rutasDelDoc().size > 40, 'no se leyeron las rutas de docs/api.md')
})
