'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

const config = require('../config')
const { ApiError } = require('../utils/errors')

/**
 * Biblioteca de ISOs del host: lo que hay en `config.infra.isosPath`.
 *
 * Es de SOLO LECTURA a proposito. Los archivos se dejan por scp y aparecen
 * solos; no hay subida por HTTP -- son varios GB por request, con su
 * `client_max_body_size` y su temporal a medio escribir-- ni catalogo en base,
 * que seria una segunda fuente de verdad que hay que mantener en sincro con el
 * directorio y que miente el dia que alguien borra un archivo a mano.
 */

/** Guard identico al de `diskImage.assertInsideImages`: nunca salir del directorio. */
function assertInsideIsos (filePath) {
  const root = path.resolve(config.infra.isosPath)
  const resolved = path.resolve(filePath)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`${filePath} queda fuera de ${root}: operacion rechazada`)
  }
  return resolved
}

/**
 * Los ISOs disponibles. Si el directorio no existe todavia devuelve la lista
 * vacia en vez de reventar: una instalacion nueva no tiene por que tenerlo, y
 * "no hay ninguno" es una respuesta valida que la pantalla sabe mostrar.
 */
async function list () {
  let entradas
  try {
    entradas = await fs.readdir(config.infra.isosPath, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }

  const isos = []
  for (const e of entradas) {
    if (!e.isFile() || !e.name.toLowerCase().endsWith('.iso')) continue
    const completo = path.join(config.infra.isosPath, e.name)
    const st = await fs.stat(completo)
    isos.push({ filename: e.name, size_bytes: st.size, modified_at: st.mtime })
  }
  return isos.sort((a, b) => a.filename.localeCompare(b.filename))
}

/**
 * Resuelve el nombre que mando el cliente a una ruta absoluta.
 *
 * Compara contra el listado REAL en vez de concatenar y despues comprobar que no
 * se salio del directorio, que es lo que hace `templates.resolveImagePath`. Es
 * mas estricto y aca hace falta: alli el path lo escribe un administrador al dar
 * de alta una plantilla, y aca viene de un request. Ademas de descartar
 * `../../etc/passwd`, esto descarta lo que queda ADENTRO del directorio pero no
 * es un ISO servible: un subdirectorio, un symlink colgante, un archivo a medio
 * copiar con otra extension.
 */
async function resolve (filename) {
  const isos = await list()
  const encontrado = isos.find((i) => i.filename === filename)
  if (!encontrado) {
    // 404 y no un Error pelado: el nombre lo elige el cliente, asi que pedir uno
    // que no existe -- o intentar un `../../etc/passwd`-- es un error DE PEDIDO.
    // Con un Error comun salia un 500, que ademas ensucia el log de errores del
    // servidor con lo que en realidad es un request invalido.
    throw ApiError.notFound(`No existe el ISO "${filename}" en la biblioteca del host`)
  }
  return assertInsideIsos(path.join(config.infra.isosPath, filename))
}

/**
 * El ISO de drivers virtio, si esta.
 *
 * Se busca por prefijo y se toma el de nombre mas alto porque el archivo lleva
 * la version adentro (`virtio-win-0.1.285.iso`): clavar el nombre exacto en la
 * configuracion obligaria a editarla cada vez que se baja una version nueva, y
 * el sintoma de olvidarse seria una VM de Windows que no ve su disco.
 *
 * Devuelve `null` si no hay ninguno: es opcional, y una VM vacia de Linux no lo
 * necesita.
 */
async function driversIso () {
  const isos = await list()
  const candidatos = isos
    .filter((i) => i.filename.toLowerCase().startsWith('virtio-win'))
    .sort((a, b) => a.filename.localeCompare(b.filename))
  if (!candidatos.length) return null
  return path.join(config.infra.isosPath, candidatos[candidatos.length - 1].filename)
}

module.exports = { list, resolve, driversIso, assertInsideIsos }
