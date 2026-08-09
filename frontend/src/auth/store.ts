import { create } from 'zustand'

export interface Role {
  id: number
  slug: 'user' | 'admin' | 'superadmin'
  name: string
  /**
   * Jerarquía: nadie asigna un rol de nivel igual o superior al propio, salvo
   * el superadmin (`routes/users.js`, `resolveRole`). Lo manda el backend tanto
   * en el login como en `/auth/me`, así que no es opcional — y el selector de
   * roles depende de él para no ofrecer lo que el backend rechaza con 403.
   */
  level: number
}

export interface AuthUser {
  id: number
  email: string
  full_name: string
  status: string
  /**
   * Saldo tal como lo devolvió `/auth/me` en la última reconciliación. **No se
   * usa para mostrar el saldo en pantalla**: para eso está `['billing','me']`,
   * que se refresca solo y trae además consumo y autonomía. Este campo existe
   * porque lo manda el backend y porque `sameUser()` lo compara.
   */
  credits: number
  /** Idioma del panel. Lo aplica `AppProviders` cuando llega `/auth/me`. */
  locale: string
  /** Id del tema visual. Un id desconocido cae al default al pintar. */
  theme: string
  /**
   * Clave pública de la foto de perfil, o `null`. Se renueva en cada subida,
   * que es lo que permite cachear la imagen para siempre.
   */
  avatar_key: string | null
  role: Role
  permissions: string[]
}

interface AuthState {
  accessToken: string | null
  refreshToken: string | null
  user: AuthUser | null
  setSession: (accessToken: string, refreshToken: string, user: AuthUser) => void
  setAccessToken: (accessToken: string) => void
  setUser: (user: AuthUser) => void
  clear: () => void
  hasPermission: (perm: string) => boolean
}

const ACCESS_KEY = 'vpscp_access_token'
const REFRESH_KEY = 'vpscp_refresh_token'
const USER_KEY = 'vpscp_user'
const LOGOUT_REASON_KEY = 'vpscp_logout_reason'

function loadUser (): AuthUser | null {
  const raw = sessionStorage.getItem(USER_KEY)
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

/**
 * `hasPermission` es estado derivado, no un closure sobre `get()`.
 *
 * Siendo un closure fijo, `useAuthStore((s) => s.hasPermission)` devolvía
 * siempre la MISMA referencia, así que zustand no notificaba nunca a esos
 * suscriptores: las páginas que deciden qué botones mostrar solo se
 * redibujaban de rebote, porque `AppShell` se suscribe al store entero. Con la
 * función recalculada junto al usuario, un cambio de rol se propaga solo.
 */
function makeHasPermission (user: AuthUser | null) {
  const perms = new Set(user?.permissions ?? [])
  return (perm: string) => perms.has(perm)
}

/**
 * Igualdad por valor del usuario de sesión.
 *
 * `/auth/me` devuelve un objeto nuevo en cada revalidación. Sin comparar, cada
 * F5 y cada vuelta a la pestaña reescribirían el store para pintar exactamente
 * lo mismo, redibujando el árbol entero. `permissions` se compara como
 * conjunto: el orden lo decide el `pluck` de la base y no es parte del
 * significado.
 *
 * ------------------------------------------------------------------------
 * TODO CAMPO NUEVO DEL USUARIO TIENE QUE ENTRAR ACÁ
 * ------------------------------------------------------------------------
 *
 * Es la trampa silenciosa de este archivo. Si falta un campo: se guarda el
 * cambio, el servidor lo acepta, la pantalla lo muestra… y en la siguiente
 * revalidación de `/auth/me` —que `useAuthMe` dispara **al volver a la
 * pestaña**— esta función dice "es el mismo usuario", `setUser` corta antes de
 * escribir, el `sessionStorage` conserva el valor viejo y **la próxima recarga
 * vuelve atrás**.
 *
 * El síntoma es "a veces no me guarda el tema", aparece minutos después de la
 * acción, y sobrevive a cualquier prueba manual rápida.
 */
function sameUser (a: AuthUser | null, b: AuthUser | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return a.id === b.id &&
    a.email === b.email &&
    a.full_name === b.full_name &&
    a.status === b.status &&
    Number(a.credits) === Number(b.credits) &&
    a.locale === b.locale &&
    a.theme === b.theme &&
    a.avatar_key === b.avatar_key &&
    a.role?.id === b.role?.id &&
    a.role?.slug === b.role?.slug &&
    a.role?.name === b.role?.name &&
    a.role?.level === b.role?.level &&
    a.permissions.length === b.permissions.length &&
    a.permissions.every((p) => b.permissions.includes(p))
}

const initialUser = loadUser()

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: sessionStorage.getItem(ACCESS_KEY),
  refreshToken: sessionStorage.getItem(REFRESH_KEY),
  user: initialUser,
  hasPermission: makeHasPermission(initialUser),
  setSession: (accessToken, refreshToken, user) => {
    sessionStorage.setItem(ACCESS_KEY, accessToken)
    sessionStorage.setItem(REFRESH_KEY, refreshToken)
    sessionStorage.setItem(USER_KEY, JSON.stringify(user))
    set({ accessToken, refreshToken, user, hasPermission: makeHasPermission(user) })
  },
  setAccessToken: (accessToken) => {
    sessionStorage.setItem(ACCESS_KEY, accessToken)
    set({ accessToken })
  },
  setUser: (user) => {
    // Cortar acá es lo que impide el bucle: la reconciliación escribe en cada
    // revalidación y el `AuthGuard` observa el store. Si el dato no cambió no
    // hay `set`, no hay re-render, y no hay efecto que vuelva a disparar.
    if (sameUser(get().user, user)) return
    sessionStorage.setItem(USER_KEY, JSON.stringify(user))
    set({ user, hasPermission: makeHasPermission(user) })
  },
  clear: () => {
    sessionStorage.removeItem(ACCESS_KEY)
    sessionStorage.removeItem(REFRESH_KEY)
    sessionStorage.removeItem(USER_KEY)
    sessionStorage.removeItem(LOGOUT_REASON_KEY)
    set({ accessToken: null, refreshToken: null, user: null, hasPermission: makeHasPermission(null) })
  }
}))

/**
 * Por qué la sesión terminó, para que el login pueda explicarlo.
 *
 * El cliente HTTP vive fuera del Router: cuando descubre que la cuenta quedó
 * suspendida no puede navegar pasando `state`. `sessionStorage` es el único
 * canal que sobrevive al `clear()` y a la redirección.
 */
export type LogoutReason = 'suspended' | 'expired' | 'unverified'

/** Se escribe DESPUÉS de `clear()`, que borra esta misma clave. */
export function setLogoutReason (reason: LogoutReason) {
  sessionStorage.setItem(LOGOUT_REASON_KEY, reason)
}

/**
 * Lectura de un solo uso: el cartel se muestra una vez. Si quedara guardado,
 * "tu sesión finalizó" reaparecería en cada recarga del login, incluso mucho
 * después de que dejara de ser cierto.
 */
export function takeLogoutReason (): LogoutReason | null {
  const reason = peekLogoutReason()
  if (reason) sessionStorage.removeItem(LOGOUT_REASON_KEY)
  return reason
}

/**
 * Lectura que NO consume. La usa el `AuthGuard` para elegir a dónde mandar a
 * quien se quedó sin sesión: quien fue suspendido va a su pantalla, el resto al
 * login. Consumir el motivo ahí lo dejaría sin explicación al llegar.
 */
export function peekLogoutReason (): LogoutReason | null {
  return sessionStorage.getItem(LOGOUT_REASON_KEY) as LogoutReason | null
}
