// No es un componente: la traduccion va por la variante imperativa.
import { tRaw } from '../../i18n/t'

/**
 * "Acceso rápido" del home: las últimas VMs que el usuario abrió.
 *
 * Vive en `localStorage` a propósito, no en el servidor: es una comodidad de
 * navegación, no un dato del panel, y guardarla en el cliente evita sumarle una
 * tabla y un endpoint al backend por algo que solo le importa a ese navegador.
 * Guarda el nombre además del id para poder pintar la tarjeta sin esperar a que
 * responda la API.
 *
 * Dos consecuencias de esa decisión, que hay que sostener acá porque nadie más
 * puede:
 *
 * 1. **La clave es por usuario.** `localStorage` es del navegador, no de la
 *    sesión: con una sola clave, quien iniciaba sesión después veía los nombres
 *    de las VMs del anterior y, al hacer clic, un 404.
 * 2. **Borrar una VM tiene que borrarla de acá.** El nombre está cacheado, así
 *    que la tarjeta muerta se pintaba igual de bien que una viva. `forgetVm`
 *    cubre el borrado que hizo este navegador; para todo lo demás -- otra
 *    pestaña, otro dispositivo, una transferencia de dueño -- el panel cruza la
 *    lista contra las VMs que existen y persiste el resultado con
 *    `writeRecentVms`.
 */

import { useAuthStore } from '../../auth/store'

/** La clave real es `${KEY_PREFIX}:${userId}`. El prefijo pelado es la clave
 *  global de antes del namespacing, que se descarta: sin dueño no se le puede
 *  atribuir a nadie. */
const KEY_PREFIX = 'vpscp_recent_vms'
const MAX = 4

export interface RecentVm {
  id: number
  name: string
  at: number
}

function storageKey (): string | null {
  const id = useAuthStore.getState().user?.id
  return id ? `${KEY_PREFIX}:${id}` : null
}

export function readRecentVms (): RecentVm[] {
  try { localStorage.removeItem(KEY_PREFIX) } catch { /* modo privado */ }

  const key = storageKey()
  if (!key) return []
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(0, MAX) : []
  } catch {
    return []
  }
}

export function writeRecentVms (list: RecentVm[]) {
  const key = storageKey()
  if (!key) return
  try {
    // Lista vacía es no tener clave: si no, un usuario que nunca abrió una VM
    // igual dejaría un `[]` colgado en el navegador.
    if (list.length === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(list.slice(0, MAX)))
  } catch { /* cuota llena o modo privado: no vale romper por esto */ }
}

export function rememberVm (id: number, name: string) {
  const now = Date.now()
  const rest = readRecentVms().filter((r) => r.id !== id)
  writeRecentVms([{ id, name, at: now }, ...rest])
}

/** La VM dejó de existir para este usuario: se la saca del acceso rápido. */
export function forgetVm (id: number) {
  const current = readRecentVms()
  const next = current.filter((r) => r.id !== id)
  if (next.length !== current.length) writeRecentVms(next)
}

export function describeAge (at: number): string {
  const mins = Math.floor((Date.now() - at) / 60000)
  if (mins < 1) return tRaw('common.age.justNow')
  if (mins < 60) return tRaw('common.age.minutes', { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return tRaw('common.age.hours', { n: hours })
  const days = Math.floor(hours / 24)
  return tRaw('common.age.days', { n: days })
}
