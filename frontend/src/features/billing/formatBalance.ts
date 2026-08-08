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
 */

export interface BalanceView {
  /** Lo que se muestra como saldo: nunca negativo. */
  display: string
  /** Cuánto se debe, o `null` si el saldo está en verde. */
  debt: number | null
}

export function formatBalance (balance: number, decimals = 2): BalanceView {
  if (balance < 0) {
    return { display: (0).toFixed(decimals), debt: Math.abs(balance) }
  }
  return { display: balance.toFixed(decimals), debt: null }
}

/**
 * La deuda se muestra con más decimales que el saldo: redondeada a 2 daría
 * "debés 0.00", que es a la vez falso y absurdo.
 */
export function formatDebt (debt: number): string {
  return debt < 0.01 ? debt.toFixed(4) : debt.toFixed(2)
}
