import { create } from 'zustand'
import { DEFAULT_DARK_THEME_ID, DEFAULT_THEME_ID, isThemeId, themeDef, type ThemeId } from './catalog'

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
 *
 * ------------------------------------------------------------------------
 * LO DETECTADO NO SE GUARDA, Y ES LO QUE HACE QUE «AUTOMÁTICO» SEA AUTOMÁTICO
 * ------------------------------------------------------------------------
 *
 * Cuando no hay nada elegido, el tema sale de `prefers-color-scheme` — y **no se
 * escribe en `localStorage`**. Escribirlo sería convertir una suposición en una
 * preferencia: el panel dejaría de seguir al sistema apenas se abre una vez, y
 * quien tenga el cambio automático al atardecer no lo vería pasar nunca. Solo
 * `setThemeId` escribe, o sea solo una elección explícita.
 *
 * La ausencia de la clave ES el centinela de «nadie eligió» — la misma
 * convención que usa `i18n/locale.ts` con el idioma. Por eso no hay un valor
 * `'auto'` guardado: sería un valor que `isThemeId` tiene que rechazar y que a
 * la vez todos los lectores tienen que entender, incluido el script del HTML,
 * que no puede consultar el catálogo.
 *
 * Efecto lateral bueno en una máquina compartida: quien nunca eligió no deja
 * ninguna clave, así que la próxima persona arranca con SU sistema operativo y
 * no con el tema de la anterior.
 */

const THEME_KEY = 'vpscp_theme'
const THEME_BG_KEY = 'vpscp_theme_bg'

/**
 * El tema que pide el sistema operativo, sin mirar nada guardado.
 *
 * Es el escalón que le faltaba al tema y el idioma ya tenía: `resolveInitialLocale()`
 * mira `navigator.languages` cuando no hay nada elegido, y acá no había
 * equivalente —el panel caía directo al claro—, así que quien tiene el sistema
 * en oscuro recibía una pantalla blanca en el login.
 */
export function resolveOsThemeId (): ThemeId {
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
      ? DEFAULT_DARK_THEME_ID
      : DEFAULT_THEME_ID
  } catch {
    // `matchMedia` puede no existir en un navegador viejo. No poder consultar el
    // sistema no es motivo para no arrancar.
    return DEFAULT_THEME_ID
  }
}

/** Si hay una elección guardada en esta máquina, y cuál. */
export function hayEleccionGuardada (): boolean {
  try {
    return isThemeId(window.localStorage.getItem(THEME_KEY))
  } catch {
    return false
  }
}

/**
 * Resuelve el tema inicial. Igual que `resolveInitialLocale()`: elección
 * guardada → sistema operativo → el claro por defecto.
 *
 * `isThemeId` y no `themeDef(...).id`, y el cambio importa: un id guardado que
 * el panel ya no conoce —una preferencia vieja, un tema que se quitó— ahora cae
 * a la detección automática en vez de caer al claro. Un id que no se puede
 * honrar no es una preferencia. `themeDef` sigue con su respaldo intacto para
 * pintar, que es otra cosa.
 */
function leerInicial (): ThemeId {
  try {
    const guardado = window.localStorage.getItem(THEME_KEY)
    if (isThemeId(guardado)) return guardado
  } catch {
    // localStorage puede fallar en modo privado de algunos navegadores.
  }
  return resolveOsThemeId()
}

interface ThemeState {
  id: ThemeId
  /**
   * `true` mientras nadie eligió a mano en esta máquina: el id de arriba lo puso
   * el sistema operativo y tiene que seguirlo si cambia. Se deriva al arrancar
   * en vez de guardarse, que es justo lo que evita que se pudra.
   */
  auto: boolean
  setThemeId: (id: ThemeId | string) => void
  /** Re-resuelve contra el sistema operativo. No hace nada si ya hubo elección. */
  sincronizarConElSistema: () => void
}

export const useThemeStore = create<ThemeState>((set) => ({
  // Lectura SÍNCRONA: el primer render de React ya sale con el tema correcto,
  // así que no hay salto de claro a oscuro dentro de la aplicación.
  id: leerInicial(),
  auto: !hayEleccionGuardada(),
  setThemeId: (id) => {
    const def = themeDef(id)
    try {
      window.localStorage.setItem(THEME_KEY, def.id)
      window.localStorage.setItem(THEME_BG_KEY, def.tokens.default)
    } catch {
      // Sin persistencia el tema vale para esta pestaña y nada más. No es motivo
      // para no aplicarlo.
    }
    // Elegir a mano apaga el automático: a partir de acá manda la elección, no
    // el sistema operativo.
    set({ id: def.id, auto: false })
  },
  sincronizarConElSistema: () => {
    // Devolver el estado sin tocar es un no-op de verdad en zustand: corta por
    // `Object.is`, así que no repinta.
    set((s) => (s.auto ? { ...s, id: resolveOsThemeId() } : s))
  }
}))

export function getThemeId (): ThemeId {
  return useThemeStore.getState().id
}
