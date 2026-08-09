import { HORAS_MES } from './constants'

/**
 * Las conversiones que el panel hace en todas partes.
 *
 * Ninguna es difícil; el punto es que estaban escritas a mano entre cinco y
 * siete veces cada una, y una copia con un redondeo distinto es un número que
 * no cierra con el de la pantalla de al lado.
 */

/** MB a GB, que es como se piensa la RAM. */
export function gb (mb: number): number {
  return Math.round(mb / 1024)
}

/**
 * Los decimales de un importe en CRÉDITOS: la escala real de `users.credits`,
 * que es `DECIMAL(12,6)`.
 *
 * Es un número fijo y no una regla adaptativa, y eso es una corrección. Hubo dos
 * reglas conviviendo —una para tarifas, que daba seis decimales por debajo de 1;
 * otra para saldos, que los daba por debajo de 0,01— y lo único que consiguieron
 * fue que el MISMO importe se escribiera distinto según la pantalla: un saldo de
 * 0,05 se leía «0,050000» en Cargar saldo y «0,05» en la barra superior.
 *
 * El motivo por el que hacían falta sigue siendo cierto: el panel cobra por hora
 * y prorratea por segundo, así que los importes normales van de 0,000114 a
 * 732,00, y con dos decimales los de abajo desaparecen. La respuesta ya no es
 * adivinar cuántos decimales merece cada número, sino usar siempre los que la
 * moneda tiene. Se leen ceros de más; a cambio ningún importe puede mentir ni
 * discrepar entre dos pantallas.
 *
 * Los PESOS no usan esto: van con los dos decimales de `formatearMonto`.
 */
export const DECIMALES_CREDITO = 6

/**
 * El precio por hora, en mensual. Es la escala en la que se compara un plan:
 * nadie tiene idea de si 0,0137 por hora es caro.
 */
export function porMes (hourly: number, decimales = DECIMALES_CREDITO): string {
  return (hourly * HORAS_MES).toFixed(decimales)
}

/** El precio por hora, en la cadencia real del cobro. */
export function porMinuto (hourly: number): string {
  return (hourly / 60).toFixed(DECIMALES_CREDITO)
}

/** Una fecha ISO del backend, en la zona del navegador. */
export function fecha (iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : '—'
}
