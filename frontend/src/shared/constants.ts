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

/**
 * Cada cuánto se vuelve a pedir el estado de las VMs para que se actualice solo,
 * en el listado y en el detalle.
 *
 * Vive acá y no en cada pantalla porque las dos tienen que moverse al mismo
 * ritmo: con dos valores distintos, pasar del listado al detalle cambiaría cada
 * cuánto se refresca lo mismo, sin ningún motivo visible.
 *
 * Diez segundos y no uno. El listado le cuesta al host un único `virsh list
 * --all` para todas las máquinas —cacheado dos segundos en el backend—, pero
 * sigue siendo un proceso por ciclo, y el dato que se mira (encendida o apagada)
 * no cambia más rápido que eso. El sondeo se corta con la ventana sin foco: ver
 * `useWindowFocused`.
 */
export const REFRESCO_ESTADO_MS = 10_000

/** Cómo se llama cada familia de sistema operativo en la interfaz. */
export const OS_LABEL: Record<string, string> = {
  linux: 'Linux',
  windows: 'Windows',
  // 'Linux' y 'Windows' son nombres propios; solo este ultimo es texto.
  get unknown () { return tRaw('common.os.unknown') }
}
