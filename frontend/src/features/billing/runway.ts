// No es un componente: la traduccion va por la variante imperativa.
import { tRaw } from '../../i18n/t'

/**
 * Autonomía en lenguaje humano.
 *
 * El saldo suelto no dice nada: 40 créditos son un mes o dos días según lo que
 * haya prendido. Lo que el usuario necesita saber es cuándo se le apaga todo.
 *
 * Vive acá y no en el panel de inicio porque lo usan también el saldo de la
 * barra superior y el ABM de usuarios. Estando allá, la barra —que está montada
 * en todas las pantallas— arrastraba el panel de inicio entero al bundle
 * inicial, y ninguna página podía cargarse de forma diferida.
 */
export function describeRunway (hours: number | null): string {
  if (hours === null) return tRaw('common.runway.noBurn')
  if (hours <= 0) return tRaw('common.runway.noBalance')
  // Debajo de una hora hay que bajar de unidad, y no es un caso raro: desde que
  // se puede crear una VM con un minuto de saldo, ES el caso. Con solo la rama de
  // horas, `Math.floor` mostraba "0 h" para todo lo que fuera menos de sesenta
  // minutos -- indistinguible de no tener saldo, y sin moverse nunca mientras la
  // autonomía real bajaba.
  if (hours < 1) {
    const minutos = Math.floor(hours * 60)
    if (minutos < 1) return tRaw('common.runway.seconds', { seconds: Math.max(1, Math.round(hours * 3600)) })
    return tRaw('common.runway.minutes', { minutes: minutos })
  }
  if (hours < 48) return `${Math.floor(hours)} h`
  const days = Math.floor(hours / 24)
  if (days < 60) return tRaw('common.runway.days', { days })
  return tRaw('common.runway.months', { months: Math.floor(days / 30) })
}
