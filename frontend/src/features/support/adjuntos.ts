import { redimensionarCaptura, ImagenInvalida } from '../../shared/resizeImage'
import type { AdjuntoSubida } from '../../api/endpoints'

/**
 * Preparación de los adjuntos antes de subirlos: capturas y documentos.
 *
 * Los topes están DUPLICADOS a propósito con los del backend, y no es
 * descuido: el servidor es el que manda, pero si el que corta es nginx —que
 * tiene su propio límite— la respuesta es una página HTML, y el cliente la
 * muestra como "UNKNOWN" porque no puede parsearla como JSON. Comprobar acá es
 * lo que hace que el usuario reciba un mensaje entendible en vez de eso.
 *
 * Las dos categorías se preparan distinto, y esa es la razón de este archivo:
 *
 *  - **Imagen**: se recomprime en el navegador (`redimensionarCaptura`). Una
 *    captura de 4 MB llega convertida en 200 KB de WebP.
 *  - **Documento**: se manda tal cual. Un PDF o un ZIP ya vienen comprimidos y
 *    no se pueden recodificar sin romperlos, así que lo único que se puede hacer
 *    es medirlos y rechazar los que no entran.
 *
 * Antes TODOS los archivos pasaban por el redimensionador, que los decodifica en
 * un canvas: un PDF moría ahí con un error de "no es una imagen".
 */

export const MAX_ADJUNTOS = 3

/** Coincide con `MAX_TOTAL_CHARS` del backend. */
const MAX_TOTAL_CHARS = 7_400_000
/** Coincide con `MAX_BYTES_DOC` del backend. */
export const MAX_BYTES_DOC = 5 * 1024 * 1024
/** El mismo tope en MB, que es como se le cuenta al usuario. */
export const MAX_MB = MAX_BYTES_DOC / 1024 / 1024

/**
 * El mime de cada extensión, y el porqué de no usar `file.type`.
 *
 * `file.type` lo completa el sistema operativo con su tabla de tipos, y para
 * estos formatos es poco confiable: en Windows sin Office instalado un `.xlsx`
 * llega como `application/octet-stream`, y un `.rar` llega vacío en la mayoría
 * de los navegadores. Como el backend exige que lo declarado coincida con lo
 * sniffeado, confiar en `file.type` sería rechazar archivos perfectamente
 * válidos según qué tenga instalado el usuario.
 *
 * La extensión, en cambio, es la misma en todas las máquinas. Y no debilita
 * nada: el servidor igual mira los bytes y rechaza lo que no coincida.
 */
const MIME_POR_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  zip: 'application/zip',
  rar: 'application/vnd.rar'
}

/** Lo que va en el `accept` del selector de archivos. */
export const ACCEPT_ADJUNTOS = 'image/*,.pdf,.xls,.xlsx,.zip,.rar'

export class AdjuntosInvalidos extends Error {
  constructor (public motivo: 'muchos' | 'pesados' | 'tipo' | 'no-procesable') {
    super(motivo)
    this.name = 'AdjuntosInvalidos'
  }
}

function extensionDe (nombre: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(nombre.trim())
  return m ? m[1].toLowerCase() : ''
}

export function esImagen (mime: string): boolean {
  return mime.startsWith('image/')
}

/**
 * Lee un archivo tal cual y lo devuelve como data-URL con el mime que le
 * corresponde por extensión.
 *
 * Se arma el prefijo a mano en vez de usar `readAsDataURL` porque ese usa
 * `file.type`, que es justo el dato que no sirve acá (ver `MIME_POR_EXTENSION`).
 */
function leerComoDataUrl (file: File, mime: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const lector = new FileReader()
    lector.onerror = () => reject(new AdjuntosInvalidos('no-procesable'))
    lector.onload = () => {
      const resultado = lector.result
      if (typeof resultado !== 'string') return reject(new AdjuntosInvalidos('no-procesable'))
      // `readAsDataURL` ya devuelve `data:<algo>;base64,<datos>`; se le cambia
      // solo la cabecera, así no hay que convertir los bytes a base64 a mano.
      const coma = resultado.indexOf(',')
      if (coma === -1) return reject(new AdjuntosInvalidos('no-procesable'))
      resolve(`data:${mime};base64,${resultado.slice(coma + 1)}`)
    }
    lector.readAsDataURL(file)
  })
}

/** Comprime las imágenes, lee los documentos, y valida el presupuesto total. */
export async function prepararAdjuntos (files: File[]): Promise<AdjuntoSubida[]> {
  if (!files.length) return []
  if (files.length > MAX_ADJUNTOS) throw new AdjuntosInvalidos('muchos')

  const salida: AdjuntoSubida[] = []
  for (const file of files) {
    const mime = MIME_POR_EXTENSION[extensionDe(file.name)]
    if (!mime) throw new AdjuntosInvalidos('tipo')

    if (esImagen(mime)) {
      try {
        salida.push({ filename: file.name, data_url: await redimensionarCaptura(file) })
      } catch (err) {
        if (err instanceof ImagenInvalida) {
          throw new AdjuntosInvalidos(err.motivo === 'no-imagen' ? 'tipo' : 'no-procesable')
        }
        throw err
      }
    } else {
      // El documento se mide ANTES de leerlo: `size` ya lo sabe el navegador, y
      // así un ZIP de 200 MB se rechaza sin cargarlo entero en memoria.
      if (file.size > MAX_BYTES_DOC) throw new AdjuntosInvalidos('pesados')
      salida.push({ filename: file.name, data_url: await leerComoDataUrl(file, mime) })
    }
  }

  const total = salida.reduce((suma, a) => suma + a.data_url.length, 0)
  if (total > MAX_TOTAL_CHARS) throw new AdjuntosInvalidos('pesados')

  return salida
}
