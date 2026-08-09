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
 * Cuántos decimales necesita una TARIFA para no mentir.
 *
 * Debajo de 1 van los seis decimales de la escala real y no los dos de lectura:
 * una tarifa horaria de un plan de 10 al mes son 0,013699, que con dos sale
 * «0,01» —un 27% de error— y una red VPN sale «0,00», o sea afirmar que algo es
 * gratis. Es el mismo criterio del PDF del backend, y por eso los dos números
 * coinciden.
 *
 * Vive acá y no dentro de `formatearMontoAuto` porque hay importes que no pasan
 * por `Intl`: los de las vistas de contabilidad, que escriben el número crudo.
 */
export function decimalesPara (n: number): number {
  const v = Math.abs(n || 0)
  return v > 0 && v < 1 ? 6 : 2
}

/**
 * Cuántos decimales necesita un SALDO. Es una pregunta distinta de la anterior,
 * y confundirlas es fácil porque las dos hablan de plata.
 *
 * A una tarifa se le exige precisión SIEMPRE que esté debajo de 1, porque el
 * número se usa para comparar planes. A un saldo no: 0,05 créditos se lee
 * perfecto como «0,05» y escribirlo «0,050000» es ruido. Lo único intolerable es
 * que un saldo que EXISTE se muestre como cero, y eso pasa recién por debajo de
 * 0,005.
 *
 * Ese es el bug que esta función viene a cerrar. El saldo tenía dos decimales
 * fijos, y al bajar la unidad mínima de la hora al minuto TODO el saldo de quien
 * compra minutos cayó debajo de la resolución de la pantalla: 0,001096 créditos
 * —más de un minuto de VM— se mostraba «0,00» desde el instante mismo de la
 * recarga y hasta después de que la VM se suspendiera. No había forma de
 * distinguir «me queda un minuto» de «no tengo nada».
 */
export function decimalesDeSaldo (n: number): number {
  const v = Math.abs(n || 0)
  return v > 0 && v < 0.01 ? 6 : 2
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
