import { tRaw } from '../i18n/t'

/**
 * Constantes que estaban copiadas por todo el panel.
 *
 * `HORAS_MES` llegó a estar declarada en cuatro archivos y escrita a mano en
 * otros tres. No es una constante cualquiera: es la que convierte el precio por
 * hora —la unidad real de cobro— a la unidad en la que el panel lo muestra. Con
 * siete copias, cambiarla en seis lugares y olvidarse del séptimo da una
 * pantalla que muestra un precio distinto al que se cobra, sin que nada falle.
 */

/** El mes promedio (365·24/12), la misma constante que usa el backend. */
export const HORAS_MES = 730

/**
 * Cuántas horas tiene cada unidad de tiempo que el panel sabe manejar.
 *
 * Espejo de `HORAS_POR_UNIDAD` de `backend/src/utils/schemas.js`. `year` se
 * deriva de `HORAS_MES` y no se escribe 8760, por lo mismo que allá: los dos
 * valen igual hoy por construcción, y derivarlo garantiza que si alguien
 * discute el mes promedio el año lo acompañe.
 *
 * Vive acá y no en `tarifas.ts` —donde estaba— porque desde que la unidad de
 * venta se elige (`billing_settings.price_unit`) dejó de ser una pieza del
 * presupuestador: la usan los tipos de la API, los formateadores y media docena
 * de pantallas. Que la tabla tenga un solo hogar es lo que hace que el tipo
 * `Periodo` no pueda separarse de ella.
 */
export const HORAS_POR_UNIDAD = {
  minute: 1 / 60,
  hour: 1,
  day: 24,
  month: HORAS_MES,
  year: HORAS_MES * 12
} as const

/** Una unidad de tiempo del panel. Se deriva de la tabla: no puede desfasarse. */
export type Periodo = keyof typeof HORAS_POR_UNIDAD

/** Las unidades en orden creciente: el orden en que se ofrecen. */
export const PERIODOS: Periodo[] = ['minute', 'hour', 'day', 'month', 'year']

/**
 * Los decimales con los que el servidor guarda una TARIFA horaria: la escala
 * real de las columnas `decimal(18,10)`.
 *
 * No son los del dinero —eso es `DECIMALES_CREDITO`, seis—. Una tarifa necesita
 * más porque se convierte de una unidad a otra: un precio escrito por mes se
 * divide por 730 para guardarlo, y con seis decimales «5 por mes» volvía a
 * leerse 4,999770. Redondear acá con este número es lo que hace que escribir un
 * precio, cambiar la unidad y volver dé el mismo precio.
 */
export const DECIMALES_TARIFA = 10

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
