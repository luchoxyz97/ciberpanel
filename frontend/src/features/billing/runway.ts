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
  if (hours < 48) return `${Math.floor(hours)} h`
  const days = Math.floor(hours / 24)
  if (days < 60) return tRaw('common.runway.days', { days })
  return tRaw('common.runway.months', { months: Math.floor(days / 30) })
}
