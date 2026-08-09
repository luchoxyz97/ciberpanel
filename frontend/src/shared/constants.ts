import { tRaw } from '../i18n/t'

/**
 * Constantes que estaban copiadas por todo el panel.
 *
 * `HORAS_MES` llegó a estar declarada en cuatro archivos y escrita a mano en
 * otros tres. No es una constante cualquiera: es la que convierte el precio por
 * hora —la unidad real de cobro— al precio mensual, que es como se piensa un
 * plan. Con siete copias, cambiarla en seis lugares y olvidarse del séptimo da
 * una pantalla que muestra un precio distinto al que se cobra, sin que nada
 * falle.
 */

/** El mes promedio (365·24/12), la misma constante que usa el backend. */
export const HORAS_MES = 730
export const MINUTOS_MES = HORAS_MES * 60

/** Cómo se llama cada familia de sistema operativo en la interfaz. */
export const OS_LABEL: Record<string, string> = {
  linux: 'Linux',
  windows: 'Windows',
  // 'Linux' y 'Windows' son nombres propios; solo este ultimo es texto.
  get unknown () { return tRaw('common.os.unknown') }
}
