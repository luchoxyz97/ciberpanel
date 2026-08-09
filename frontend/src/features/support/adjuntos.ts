import { redimensionarCaptura, ImagenInvalida } from '../../shared/resizeImage'
import type { AdjuntoSubida } from '../../api/endpoints'

/**
 * Preparación de las capturas antes de subirlas.
 *
 * Los topes están DUPLICADOS a propósito con los del backend, y no es
 * descuido: el servidor es el que manda, pero si el que corta es nginx —que
 * tiene su propio límite de 1 MB— la respuesta es una página HTML, y el cliente
 * la muestra como "UNKNOWN" porque no puede parsearla como JSON. Comprobar acá
 * es lo que hace que el usuario reciba un mensaje entendible en vez de eso.
 */

export const MAX_ADJUNTOS = 3
/** Coincide con `MAX_TOTAL_CHARS` del backend, con margen. */
const MAX_TOTAL_CHARS = 700_000

export class AdjuntosInvalidos extends Error {
  constructor (public motivo: 'muchos' | 'pesados' | 'no-imagen' | 'no-procesable') {
    super(motivo)
    this.name = 'AdjuntosInvalidos'
  }
}

/** Comprime cada archivo y valida el presupuesto total. */
export async function prepararAdjuntos (files: File[]): Promise<AdjuntoSubida[]> {
  if (!files.length) return []
  if (files.length > MAX_ADJUNTOS) throw new AdjuntosInvalidos('muchos')

  const salida: AdjuntoSubida[] = []
  for (const file of files) {
    try {
      salida.push({ filename: file.name, data_url: await redimensionarCaptura(file) })
    } catch (err) {
      if (err instanceof ImagenInvalida) {
        throw new AdjuntosInvalidos(err.motivo === 'no-imagen' ? 'no-imagen' : 'no-procesable')
      }
      throw err
    }
  }

  const total = salida.reduce((suma, a) => suma + a.data_url.length, 0)
  if (total > MAX_TOTAL_CHARS) throw new AdjuntosInvalidos('pesados')

  return salida
}
