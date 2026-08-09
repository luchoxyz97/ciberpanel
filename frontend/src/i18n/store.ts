import { create } from 'zustand'
import { LOCALES, isLocale, persistLocale, resolveInitialLocale, type Locale } from './locale'

/**
 * Estado del idioma.
 *
 * Es un store de zustand y **no** un contexto de React, por el mismo motivo por
 * el que `auth/store.ts` lo es: `api/client.ts` necesita leer el idioma para
 * mandar `Accept-Language` y vive fuera del árbol de componentes. Con un
 * contexto habría que pasarlo por parámetro hasta cada llamada.
 */

interface I18nState {
  locale: Locale
  /** Overrides cargados de la base, ya fusionados. Ver `catalog.ts`. */
  overrides: Record<string, string>
  /** Sube cada vez que cambia algo que afecta a los textos, para invalidar `t`. */
  version: number
  setLocale: (locale: Locale) => void
  setOverrides: (overrides: Record<string, string>) => void
}

export const useI18nStore = create<I18nState>((set) => ({
  locale: resolveInitialLocale(),
  overrides: {},
  version: 0,
  setLocale: (locale) => {
    if (!isLocale(locale)) return
    persistLocale(locale)
    set((s) => ({ locale, version: s.version + 1 }))
  },
  setOverrides: (overrides) => set((s) => ({ overrides, version: s.version + 1 }))
}))

/** Para los módulos que no son componentes (el cliente HTTP, los helpers). */
export function getLocale (): Locale {
  return useI18nStore.getState().locale
}

export { LOCALES }
export type { Locale }
