import { create } from 'zustand'
import { DEFAULT_THEME_ID, themeDef, type ThemeId } from './catalog'

/**
 * Qué tema está puesto.
 *
 * ------------------------------------------------------------------------
 * VIVE EN `localStorage`, NO EN `sessionStorage`
 * ------------------------------------------------------------------------
 *
 * La sesión vive en `sessionStorage` y muere al cerrar la pestaña. El tema tiene
 * que sobrevivir a eso: si muriera con la sesión, **cada login sería un flash
 * blanco** antes de que llegue `/auth/me` con la preferencia del servidor.
 *
 * Consecuencia que hay que conocer antes de "arreglarlo": `clear()` del store de
 * sesión **no debe** borrar estas claves. En una máquina compartida, quien entra
 * ve el tema del anterior durante unos 200 ms hasta que responde `/auth/me`. Es
 * cosmético y se corrige solo; borrar la clave para evitarlo reintroduce el
 * flash en cada login, que es peor y le pasa a todo el mundo.
 *
 * Se guardan DOS claves: el id, y el color de fondo ya resuelto. La segunda
 * existe para el script de `index.html`, que pinta el fondo antes de que baje el
 * JavaScript y no puede conocer el catálogo. Guardar el color en vez del id
 * evita duplicar siete hex en el HTML, que se despeinarían en la primera vez que
 * alguien agregue un tema.
 */

const THEME_KEY = 'vpscp_theme'
const THEME_BG_KEY = 'vpscp_theme_bg'

function leerInicial (): ThemeId {
  try {
    const guardado = window.localStorage.getItem(THEME_KEY)
    // `themeDef` cae al default si el id no existe: una preferencia vieja o un
    // tema que se quitó tienen que pintar el panel igual.
    return themeDef(guardado).id
  } catch {
    return DEFAULT_THEME_ID
  }
}

interface ThemeState {
  id: ThemeId
  setThemeId: (id: ThemeId | string) => void
}

export const useThemeStore = create<ThemeState>((set) => ({
  // Lectura SÍNCRONA: el primer render de React ya sale con el tema correcto,
  // así que no hay salto de claro a oscuro dentro de la aplicación.
  id: leerInicial(),
  setThemeId: (id) => {
    const def = themeDef(id)
    try {
      window.localStorage.setItem(THEME_KEY, def.id)
      window.localStorage.setItem(THEME_BG_KEY, def.tokens.default)
    } catch {
      // Sin persistencia el tema vale para esta pestaña y nada más. No es motivo
      // para no aplicarlo.
    }
    set({ id: def.id })
  }
}))

export function getThemeId (): ThemeId {
  return useThemeStore.getState().id
}
