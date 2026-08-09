// No es un componente: la traduccion va por la variante imperativa.
import { tRaw } from '../../i18n/t'

/**
 * «hace 3 minutos» a partir del último handshake de WireGuard.
 *
 * El valor entra como **epoch UNIX en segundos**, tal como sale del kernel, y se
 * compara contra el reloj del navegador. Es deliberado: la otra opción sería
 * restar contra `vpn_peers.last_handshake_at`, que viene de MariaDB, y en este
 * host eso da tres horas de más sin fallar — solo miente. El kernel y
 * `Date.now()` sí son relojes comparables.
 *
 * Vive en su propio módulo y no dentro de la página porque `App.tsx` difiere las
 * pantallas con `lazy`: un helper exportado desde una página la arrastra entera
 * al bundle de quien lo importe.
 */

/** WireGuard reintenta cada 25 s con keepalive; más de dos minutos ya es caído. */
const VIVO_MS = 150_000

export interface EstadoConexion {
  texto: string
  conectado: boolean
  nunca: boolean
}

export function desdeHandshake (epochSegundos: number | null | undefined): EstadoConexion {
  if (!epochSegundos) return { texto: tRaw('vpn.peerNeverConnected'), conectado: false, nunca: true }

  const transcurrido = Date.now() - epochSegundos * 1000
  const conectado = transcurrido < VIVO_MS

  // Un reloj adelantado del lado del cliente daría un negativo, y «hace -4
  // segundos» es peor que redondear a «recién».
  if (transcurrido < 60_000) return { texto: conectado ? tRaw('vpn.peerConnected') : tRaw('vpn.peerJustNow'), conectado, nunca: false }

  const minutos = Math.floor(transcurrido / 60_000)
  if (minutos < 60) return { texto: tRaw('vpn.peerMinutesAgo', { n: minutos }), conectado, nunca: false }

  const horas = Math.floor(minutos / 60)
  if (horas < 24) return { texto: tRaw('vpn.peerHoursAgo', { n: horas }), conectado, nunca: false }

  const dias = Math.floor(horas / 24)
  return { texto: tRaw('vpn.peerDaysAgo', { count: dias, n: dias }), conectado, nunca: false }
}

/** Bytes a una unidad legible, para el tráfico de un integrante. */
export function bytes (n: number): string {
  if (!n) return '—'
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(unidades.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 1)} ${unidades[i]}`
}
