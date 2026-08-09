/**
 * Cómo se muestra un saldo que quedó en negativo.
 *
 * El saldo **real** puede ser negativo y así se guarda a propósito: esos
 * créditos son consumo que ya ocurrió, y perdonarlos al llegar a cero regalaría
 * lo gastado entre el último cobro y el corte — cada vez, y proporcional al
 * intervalo del ciclo.
 *
 * Pero mostrarle `-0.0038` a un usuario asusta sin motivo y no le dice qué
 * hacer. Al usuario se le muestra **0.00** con la deuda al lado, explicando que
 * se descuenta de la próxima recarga. El número real no se pierde: se sigue
 * usando para todo el cálculo, y las vistas de administración lo muestran tal
 * cual (ahí es contabilidad, no tranquilidad).
 *
 * LOS DECIMALES NO SON FIJOS, y esa fue la falla. Con dos —lo que había— un
 * saldo de 0,001096 créditos se mostraba «0,00»: al bajar la unidad mínima de la
 * hora al minuto, todo el saldo de alguien que compra minutos entra por debajo
 * de la resolución de la pantalla. El usuario veía cero desde el instante de la
 * recarga y no tenía forma de distinguir «me queda un minuto» de «me quedé sin
 * nada». La regla la decide `decimalesDeSaldo`, que es la de los saldos y NO la
 * de las tarifas: acá 0,05 se escribe «0,05» y no «0,050000».
 */

import { decimalesDeSaldo } from '../../shared/format'

export interface BalanceView {
  /** Lo que se muestra como saldo: nunca negativo. */
  display: string
  /** Cuánto se debe, o `null` si el saldo está en verde. */
  debt: number | null
}

export function formatBalance (balance: number, decimals?: number): BalanceView {
  const visible = balance < 0 ? 0 : balance
  const d = decimals ?? decimalesDeSaldo(visible)
  return { display: visible.toFixed(d), debt: balance < 0 ? Math.abs(balance) : null }
}

/**
 * La deuda, con la misma regla que el saldo: redondeada a 2 daría "debés 0.00",
 * que es a la vez falso y absurdo.
 */
export function formatDebt (debt: number): string {
  return debt.toFixed(decimalesDeSaldo(debt))
}
