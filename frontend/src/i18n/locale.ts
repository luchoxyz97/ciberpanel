/**
 * Qué idioma se usa y de dónde sale.
 *
 * Sin dependencias: lo importa el cliente HTTP, que vive fuera del árbol de
 * React, y también el provider.
 */

export type Locale = 'es' | 'en'

export const LOCALES: readonly Locale[] = ['es', 'en']
export const BASE_LOCALE: Locale = 'es'

/**
 * El idioma se espeja en `localStorage` —no en `sessionStorage`, donde vive la
 * sesión— por un motivo concreto: la pantalla de **login** tiene que aparecer en
 * el idioma del usuario, y ahí todavía no hay sesión de la cual sacarlo. Lo
 * escribe la última sesión y lo lee la próxima visita.
 *
 * Es lo mismo que hace que la ventana de la consola (`window.open`, o sea un
 * documento nuevo que arranca la app de cero) salga en el idioma correcto.
 */
export const LOCALE_KEY = 'vpscp_lang'

export function isLocale (valor: unknown): valor is Locale {
  return valor === 'es' || valor === 'en'
}

/** `es-AR` y no `es` pelado: el producto está escrito en voseo. */
export function toBcp47 (locale: Locale): string {
  return locale === 'es' ? 'es-AR' : 'en-US'
}

/**
 * Resuelve el idioma inicial. **Síncrona a propósito**: corre antes del primer
 * render, así la primera pintura ya sale en el idioma correcto y no hay un salto
 * de español a inglés a la vista.
 *
 * La cadena completa es: preferencia del usuario (llega después, con
 * `/auth/me`) → esto → `es`.
 */
export function resolveInitialLocale (): Locale {
  try {
    const guardado = window.localStorage.getItem(LOCALE_KEY)
    if (isLocale(guardado)) return guardado
  } catch {
    // localStorage puede fallar en modo privado de algunos navegadores. No es
    // motivo para no arrancar.
  }

  try {
    for (const lang of navigator.languages || [navigator.language]) {
      const corto = String(lang || '').slice(0, 2).toLowerCase()
      if (isLocale(corto)) return corto
    }
  } catch {
    // idem
  }

  return BASE_LOCALE
}

export function persistLocale (locale: Locale): void {
  try {
    window.localStorage.setItem(LOCALE_KEY, locale)
  } catch {
    // Que no se pueda espejar no impide usar el panel en este idioma ahora.
  }
}
