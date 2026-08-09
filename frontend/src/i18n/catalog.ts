import { BASE_LOCALE, type Locale } from './locale'
import es from './locales/es'

/**
 * Los catálogos y su fusión.
 *
 * ------------------------------------------------------------------------
 * `es` ESTÁTICO, `en` DINÁMICO
 * ------------------------------------------------------------------------
 *
 * El catálogo español se importa de forma estática y cae en el chunk de entrada:
 * son unos 8-9 KB comprimidos de texto que **toda** pantalla necesita, y tenerlo
 * ahí evita de raíz la clase de bug "la pantalla se pintó antes que su
 * catálogo".
 *
 * El inglés se importa con `import()`, así que Vite le da su propio chunk y el
 * usuario en español —el default y la mayoría— no lo baja nunca.
 *
 * Si algún día el chunk de entrada molesta, mover `es` a dinámico son cinco
 * líneas y el mismo gate que ya usa el provider.
 *
 * ------------------------------------------------------------------------
 * LA CADENA DE RESPALDO
 * ------------------------------------------------------------------------
 *
 *   override de la base → archivo del idioma → archivo en español → la clave
 *
 * El tercer escalón es un texto real y no un placeholder: el español es el
 * idioma base y está completo por construcción, porque es de donde salen los
 * textos originales. El cuarto solo aparece si alguien escribió mal una clave.
 */

type Catalogo = Record<string, string>

const catalogos: Partial<Record<Locale, Catalogo>> = { es }

/** Carga el catálogo de un idioma. Idempotente. */
export async function cargarCatalogo (locale: Locale): Promise<void> {
  if (catalogos[locale]) return
  if (locale === 'en') {
    const mod = await import('./locales/en')
    catalogos.en = mod.default
  }
}

export function catalogoDe (locale: Locale): Catalogo {
  return catalogos[locale] || catalogos[BASE_LOCALE] || {}
}

/** Solo en desarrollo, y una vez por clave: si no, la consola se vuelve ruido. */
const avisadas = new Set<string>()

/**
 * Resuelve una clave. **Nunca lanza**: una clave faltante devuelve algo
 * renderizable, porque un texto feo es mucho mejor que una pantalla en blanco.
 */
export function resolver (clave: string, locale: Locale, overrides: Record<string, string>): string {
  const propio = overrides[clave]
  if (typeof propio === 'string') return propio

  const cat = catalogoDe(locale)
  if (typeof cat[clave] === 'string') return cat[clave]

  const base = catalogoDe(BASE_LOCALE)
  if (typeof base[clave] === 'string') return base[clave]

  if (import.meta.env.DEV && !avisadas.has(clave)) {
    avisadas.add(clave)
    console.warn(`[i18n] falta la clave: ${clave}`)
  }
  // En desarrollo se marca para que se vea en pantalla; en producción se
  // devuelve la clave pelada, que al menos da una pista de qué buscar.
  return import.meta.env.DEV ? `⟦${clave}⟧` : clave
}

/**
 * Espejo de los overrides en `localStorage`.
 *
 * Sin esto hay que elegir entre dos males: esperar la consulta antes de pintar
 * —una ida y vuelta en cada carga— o pintar con el archivo y re-renderizar,
 * que hace **saltar a la vista** los textos que un admin personalizó. Con el
 * espejo se hidrata sincrónicamente y se revalida en segundo plano: en régimen
 * no hay ni parpadeo ni bloqueo, y lo único que puede saltar es la primera carga
 * después de que alguien cambió un texto.
 */
const OVERRIDES_KEY = 'vpscp_i18n_ov'
/** Tope para no llenar `localStorage` si alguien pisa el catálogo entero. */
const OVERRIDES_MAX_CHARS = 64 * 1024

export function leerOverridesEspejados (locale: Locale): Record<string, string> {
  try {
    if (overridesDesactivados()) return {}
    const crudo = window.localStorage.getItem(`${OVERRIDES_KEY}_${locale}`)
    if (!crudo) return {}
    const parsed = JSON.parse(crudo)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

export function espejarOverrides (locale: Locale, overrides: Record<string, string>): void {
  try {
    const texto = JSON.stringify(overrides || {})
    if (texto.length > OVERRIDES_MAX_CHARS) return
    window.localStorage.setItem(`${OVERRIDES_KEY}_${locale}`, texto)
  } catch {
    // idem: no poder espejar no rompe nada de esta carga.
  }
}

/**
 * VÍA DE ESCAPE. `?i18n=off` en la URL ignora todos los overrides.
 *
 * No es un lujo: los overrides son públicos y los edita el superadmin. Si
 * alguien deja el botón de "Ingresar" con un texto roto —o vacío—, **sin esto no
 * tiene forma de volver a entrar a arreglarlo**. Queda documentado en el README
 * y en la propia pantalla del editor.
 */
export function overridesDesactivados (): boolean {
  try {
    if (new URLSearchParams(window.location.search).get('i18n') === 'off') return true
    return window.localStorage.getItem('vpscp_i18n_nooverride') === '1'
  } catch {
    return false
  }
}
