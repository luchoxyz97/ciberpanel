import { useAuthStore, setLogoutReason, type LogoutReason } from '../auth/store'
import { resetAppQueries } from '../app/queryClient'
import { getLocale } from '../i18n/store'
import { ApiError } from './ApiError'

const BASE_URL = import.meta.env.VITE_API_BASE_URL || 'http://192.168.15.2:8080/api'

// Se re-exporta para que los quince sitios que la importan de acá sigan
// funcionando: la clase se mudó a su propio módulo solo para romper un ciclo.
export { ApiError }

/**
 * Los 403 que significan "esta sesión dejó de valer", que NO son lo mismo que
 * "te falta un permiso".
 *
 * La distinción se hace por el `code`, nunca por el status: si se mirara el
 * 403 a secas, entrar a `/admin/users` sin `users.read` -- un no perfectamente
 * normal, que el `PermissionGuard` ya resuelve redirigiendo -- cerraría la
 * sesión del usuario.
 */
const SESSION_REVOKED_CODES = new Set(['ACCOUNT_SUSPENDED', 'EMAIL_NOT_VERIFIED'])

/**
 * El motivo que se le muestra al usuario según por qué cayó la sesión.
 *
 * Van juntos porque son dos situaciones opuestas: una cuenta suspendida está
 * castigada y no tiene salida propia; una sin verificar solo necesita abrir su
 * correo. Mostrarle el cartel de suspensión a la segunda la manda a escribirle
 * al soporte por algo que se resuelve sola.
 */
function motivoDeSesion (code: string): LogoutReason {
  return code === 'EMAIL_NOT_VERIFIED' ? 'unverified' : 'suspended'
}

/** Rutas donde un 401/403 es la respuesta al pedido, no la muerte de la sesión. */
function isAuthEndpoint (path: string) {
  return path === '/auth/login' || path === '/auth/refresh' || path === '/auth/logout'
}

let evicting = false

/**
 * La sesión se corta y el motivo viaja al login.
 *
 * Idempotente a propósito: cuando una cuenta queda suspendida, todas las
 * consultas en vuelo fallan a la vez y todas terminan acá.
 *
 * No hace falta navegar a mano. `clear()` deja `accessToken` en `null`, el
 * `AuthGuard` está suscripto a ese campo y renderiza el `<Navigate>` solo.
 */
function evictSession (reason: LogoutReason) {
  if (evicting) return
  evicting = true
  useAuthStore.getState().clear()
  setLogoutReason(reason)   // después del clear, que borra esta misma clave
  resetAppQueries()
  setTimeout(() => { evicting = false }, 0)
}

let refreshPromise: Promise<string | null> | null = null

async function doRefresh (): Promise<string | null> {
  const { refreshToken, setAccessToken, setUser } = useAuthStore.getState()
  if (!refreshToken) return null

  try {
    const res = await fetch(`${BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refreshToken })
    })
    if (!res.ok) {
      // Este es el camino de un suspendido cuyo access token ya venció: el
      // refresh también le responde ACCOUNT_SUSPENDED. Sin leer el cuerpo,
      // terminaría en el login sin saber por qué.
      const body = await res.json().catch(() => ({}))
      evictSession(body?.error?.code === 'ACCOUNT_SUSPENDED' ? 'suspended' : 'expired')
      return null
    }
    const { data } = await res.json()
    setAccessToken(data.access_token)
    setUser(data.user)
    useAuthStore.setState({ refreshToken: data.refresh_token })
    sessionStorage.setItem('vpscp_refresh_token', data.refresh_token)
    return data.access_token as string
  } catch {
    // El `fetch` ni siquiera llegó: no hay red. Antes se cerraba la sesión acá,
    // que es lo peor que se puede hacer con un corte de un segundo -- el token
    // sigue siendo válido y el usuario pierde dónde estaba. Se devuelve `null`,
    // el pedido falla con su 401, y el próximo intento vuelve a renovar.
    return null
  }
}

function refreshOnce (): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => { refreshPromise = null })
  }
  return refreshPromise
}

interface RequestOptions {
  method?: string
  body?: unknown
  query?: Record<string, string | number | boolean | undefined>
  isRetry?: boolean
  raw?: boolean
}

function buildUrl (path: string, query?: RequestOptions['query']) {
  const url = new URL(`${BASE_URL}${path}`)
  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
    }
  }
  return url.toString()
}

export async function apiRequest<T = unknown> (path: string, opts: RequestOptions = {}): Promise<T> {
  const { accessToken } = useAuthStore.getState()
  const headers: Record<string, string> = {}
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  // El backend traduce sus mensajes de error con esto. Es un header
  // CORS-safelisted, así que NO dispara preflight y no hay que tocar la
  // configuración de `cors()` del servidor.
  headers['Accept-Language'] = getLocale()

  const res = await fetch(buildUrl(path, opts.query), {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  })

  if (res.status === 401 && !opts.isRetry && path !== '/auth/login' && path !== '/auth/refresh') {
    const newToken = await refreshOnce()
    if (newToken) return apiRequest<T>(path, { ...opts, isRetry: true })
  }

  if (res.status === 204) return undefined as T

  const json = await res.json().catch(() => ({}))

  if (!res.ok) {
    const err = json?.error || {}
    if (res.status === 403 && SESSION_REVOKED_CODES.has(err.code) && !isAuthEndpoint(path)) {
      evictSession(motivoDeSesion(err.code))
    }
    throw new ApiError(res.status, err.code || 'UNKNOWN', err.message || res.statusText, err.details)
  }

  return opts.raw ? (json as T) : (json.data as T)
}

export async function apiRequestWithMeta<T = unknown> (path: string, opts: RequestOptions = {}): Promise<{ data: T, meta: Record<string, unknown> }> {
  const full = await apiRequest<{ data: T, meta: Record<string, unknown> }>(path, { ...opts, raw: true })
  return full
}

/**
 * Descarga un archivo desde un endpoint autenticado (hoy: el .rdp).
 *
 * No se puede resolver con un `<a href>` pelado porque la API exige el header
 * Authorization y un enlace del navegador no lo manda: el intento anterior
 * devolvía 401 y bajaba un archivo con el JSON del error adentro. Acá se pide
 * por fetch, se arma un blob y se dispara la descarga con un enlace efímero.
 */
export async function apiDownload (path: string, filename: string): Promise<void> {
  const { accessToken } = useAuthStore.getState()
  // `Accept-Language` también acá, no sólo en `apiRequest`: hay descargas cuyo
  // CONTENIDO lo arma el servidor y depende del idioma —el PDF de un
  // presupuesto, entero—, y sin este header salían siempre en el idioma base
  // aunque el panel estuviera en inglés. Es CORS-safelisted: no hay preflight.
  const authHeaders = (token: string | null): Record<string, string> => ({
    'Accept-Language': getLocale(),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  })

  let res = await fetch(buildUrl(path), { headers: authHeaders(accessToken) })

  if (res.status === 401) {
    const newToken = await refreshOnce()
    if (newToken) res = await fetch(buildUrl(path), { headers: authHeaders(newToken) })
  }

  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    const err = json?.error || {}
    throw new ApiError(res.status, err.code || 'UNKNOWN', err.message || res.statusText, err.details)
  }

  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revocar en el próximo tick: hacerlo de forma síncrona aborta la descarga.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/**
 * Baja un recurso autenticado y lo devuelve como object URL, para mostrarlo en
 * pantalla en vez de descargarlo (hoy: los adjuntos de un ticket).
 *
 * Hermano de `apiDownload` y por el mismo motivo: un `<img src>` no manda el
 * header Authorization. **Quien llama tiene que revocar la URL** cuando el
 * componente se desmonta, o cada apertura deja un blob en memoria.
 */
export async function apiBlob (path: string): Promise<string> {
  const { accessToken } = useAuthStore.getState()
  const authHeaders = (token: string | null): Record<string, string> =>
    (token ? { Authorization: `Bearer ${token}` } : {})

  let res = await fetch(buildUrl(path), { headers: authHeaders(accessToken) })
  if (res.status === 401) {
    const newToken = await refreshOnce()
    if (newToken) res = await fetch(buildUrl(path), { headers: authHeaders(newToken) })
  }
  if (!res.ok) {
    const json = await res.json().catch(() => ({}))
    const err = json?.error || {}
    throw new ApiError(res.status, err.code || 'UNKNOWN', err.message || res.statusText, err.details)
  }
  return URL.createObjectURL(await res.blob())
}

/**
 * URL pública de una foto de perfil.
 *
 * Vive acá y **no** en una página, por lo que advierte `vite.config.ts`:
 * exportar un helper desde un archivo de página rompe el corte por ruta en
 * silencio, y ya pasó dos veces en este proyecto. Este módulo ya está en el
 * chunk de entrada.
 *
 * El endpoint es público a propósito —un `<img>` no manda Authorization— y la
 * clave de 128 bits es lo que hace de autorización. Ver `routes/avatars.js`.
 */
export function avatarUrl (key: string | null | undefined): string | undefined {
  return key ? `${BASE_URL}/avatars/${key}` : undefined
}

export { BASE_URL }
