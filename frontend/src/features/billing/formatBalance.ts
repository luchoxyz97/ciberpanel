/**
 * Cómo se muestra un saldo que quedó en negativo.
 *
 * El saldo **real** puede ser negativo y así se guarda a propósito: esos
 * créditos son consumo que ya ocurrió, y perdonarlos al llegar a cero regalaría
 * lo gastado entre el último cobro y el corte — cada vez, y proporcional al
 * intervalo del ciclo.
 *
 * Pero mostrarle `-0,0038` a un usuario asusta sin motivo y no le dice qué
 * hacer. Al usuario se le muestra **cero** con la deuda al lado, explicando que
 * se descuenta de la próxima recarga. El número real no se pierde: se sigue
 * usando para todo el cálculo, y las vistas de administración lo muestran tal
 * cual (ahí es contabilidad, no tranquilidad).
 *
 * ------------------------------------------------------------------------
 * ESTO DECIDE QUÉ NÚMERO VA, NO CÓMO SE ESCRIBE
 * ------------------------------------------------------------------------
 *
 * Devuelve **números**, no texto, y quien lo llama los pasa por `credito()`.
 *
 * Antes devolvía `toFixed`, o sea que se saltaba `Intl`: la barra superior
 * escribía «0.00» con punto mientras el resto del panel escribía «0,00» con
 * coma, y encima con una regla de decimales propia. Eran dos formas distintas de
 * escribir el mismo importe conviviendo en la misma pantalla. Separando las dos
 * preguntas —cuál es el número, y cómo se escribe— la segunda queda en un solo
 * lugar para todo el panel.
 */

export interface BalanceView {
  /** El saldo a mostrar: nunca negativo. Formatearlo con `credito()`. */
  display: number
  /** Cuánto se debe, o `null` si el saldo está en verde. */
  debt: number | null
}

export function formatBalance (balance: number): BalanceView {
  return {
    display: balance < 0 ? 0 : balance,
    debt: balance < 0 ? Math.abs(balance) : null
  }
}
