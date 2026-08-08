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
 * El precio por hora, en mensual. Es la escala en la que se compara un plan:
 * nadie tiene idea de si 0,0137 por hora es caro.
 */
export function porMes (hourly: number, decimales = 2): string {
  return (hourly * HORAS_MES).toFixed(decimales)
}

/**
 * El precio por hora, en la cadencia real del cobro. Seis decimales porque con
 * dos la mayoría de las tarifas darían «0.00», que es a la vez falso y absurdo.
 */
export function porMinuto (hourly: number): string {
  return (hourly / 60).toFixed(6)
}

/** Una fecha ISO del backend, en la zona del navegador. */
export function fecha (iso: string | null | undefined): string {
  return iso ? new Date(iso).toLocaleString() : '—'
}
