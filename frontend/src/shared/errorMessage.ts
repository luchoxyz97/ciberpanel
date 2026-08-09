// No es un componente: la traduccion va por la variante imperativa.
import { tRaw } from '../i18n/t'

import { ApiError } from '../api/ApiError'

/** Lo que manda el backend en `details` cuando un schema de Zod rechaza el body. */
type DetalleDeCampo = { field: string, message: string }

function esDetalleDeCampo (d: unknown): d is DetalleDeCampo {
  return Boolean(d) && typeof (d as DetalleDeCampo).field === 'string' &&
    typeof (d as DetalleDeCampo).message === 'string'
}

/**
 * Los motivos por campo de un error de validación, indexados por nombre de campo.
 *
 * Sirve para colgar el error del `TextField` que lo causó, que es donde el
 * usuario lo está mirando. Devuelve `{}` para cualquier otro error.
 */
export function erroresPorCampo (e: unknown): Record<string, string> {
  if (!(e instanceof ApiError) || !Array.isArray(e.details)) return {}
  const out: Record<string, string> = {}
  for (const d of e.details) {
    // El primero gana: si un campo junta dos quejas, la de más arriba es la que
    // el usuario tiene que resolver primero.
    if (esDetalleDeCampo(d) && !(d.field in out)) out[d.field] = d.message
  }
  return out
}

/**
 * El mensaje que le corresponde a un error, para mostrar en pantalla.
 *
 * Estaba escrito quince veces, siempre igual:
 * `e instanceof ApiError ? e.message : 'algo salió mal'`. La forma repetida no
 * era el problema — el problema es que cada copia elegía su propio texto de
 * respaldo, así que el mismo fallo de red decía «La operación falló» en una
 * pantalla y «No se pudo ejecutar la acción» en la de al lado.
 *
 * El mensaje del backend gana siempre que exista: está redactado para el
 * usuario y suele decir exactamente qué falta (qué permiso, qué puerto, cuánto
 * saldo). El respaldo es solo para lo que nunca llegó al servidor.
 *
 * Los errores de validación son la excepción: su `message` es siempre el mismo
 * «Datos invalidos» y el motivo real viaja aparte, en `details`. Sin sumarlo
 * acá, un alta rechazada por la contraseña corta se veía en pantalla como
 * «Datos invalidos» a secas y no había forma de saber qué campo arreglar.
 */
export function errorMessage (e: unknown, respaldo?: string): string {
  // El respaldo se resuelve acá y no en el default del parámetro: un literal
  // en la firma se evalúa una sola vez, antes de que el idioma esté elegido.
  const porDefecto = respaldo ?? tRaw('common.errors.actionFailed')
  if (!(e instanceof ApiError)) return porDefecto

  const motivos = Object.values(erroresPorCampo(e))
  return motivos.length ? `${e.message}: ${motivos.join('; ')}` : e.message
}
