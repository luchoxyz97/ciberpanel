import { ApiError } from '../api/ApiError'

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
 */
export function errorMessage (e: unknown, respaldo = 'No se pudo completar la acción'): string {
  return e instanceof ApiError ? e.message : respaldo
}
