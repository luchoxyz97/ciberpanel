import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ThemeProvider, CssBaseline, Box, CircularProgress } from '@mui/material'
import { getTheme } from '../theme/theme'
import { useThemeStore } from '../theme/themeStore'
import { useI18nStore } from '../i18n/store'
import { cargarCatalogo, leerOverridesEspejados, overridesDesactivados } from '../i18n/catalog'
import { BASE_LOCALE } from '../i18n/locale'
import { useAuthStore } from '../auth/store'

/**
 * Idioma y tema, en ese orden.
 *
 * El orden importa: el tema **depende** del idioma, porque `createTheme` recibe
 * el paquete de traducciones de MUI (`esES`/`enUS`) que localiza la paginación
 * de las tablas, el `Autocomplete` y demás. Al revés no se podría.
 *
 * ------------------------------------------------------------------------
 * CÓMO SE EVITA EL PARPADEO, EN CINCO ESCALONES
 * ------------------------------------------------------------------------
 *
 * 1. Un `<script>` en `index.html` pinta el fondo antes de que baje el JS. Si no
 *    hay ninguna elección guardada, lo resuelve con `prefers-color-scheme`.
 * 2. Los dos stores leen `localStorage` de forma **síncrona**, así que el primer
 *    render de React ya sale con el tema y el idioma correctos — y, sin nada
 *    guardado, con los que pide el sistema operativo y el navegador.
 * 3. Los overrides de texto se hidratan del espejo local, también síncrono.
 * 4. Mientras nadie eligió, un listener de `matchMedia` sigue al sistema en vivo,
 *    así que cambiarlo con la pestaña abierta se ve al instante.
 * 5. Recién cuando llega `/auth/me` se aplica la preferencia del servidor, si es
 *    que difiere. Es la que gana: si no, tocar el tema en el login le cambiaría
 *    la configuración guardada a la próxima persona que entre en esa máquina.
 *
 * La cadena de precedencia, de mayor a menor: cuenta → `localStorage` → sistema
 * operativo → `gcp-light`.
 *
 * La única ventana de disonancia es la primera visita en una máquina nueva, o
 * dos usuarios distintos en la misma. Se corrige sola en el primer render
 * después de `/auth/me`.
 */
export function AppProviders ({ children }: { children: ReactNode }) {
  const themeId = useThemeStore((s) => s.id)
  const setThemeId = useThemeStore((s) => s.setThemeId)
  const auto = useThemeStore((s) => s.auto)
  const sincronizarConElSistema = useThemeStore((s) => s.sincronizarConElSistema)

  const locale = useI18nStore((s) => s.locale)
  const setLocale = useI18nStore((s) => s.setLocale)
  const setOverrides = useI18nStore((s) => s.setOverrides)

  // Selectores atómicos: si se leyera el store entero, cualquier cambio de
  // sesión repintaría el árbol completo.
  const userTheme = useAuthStore((s) => s.user?.theme)
  const userLocale = useAuthStore((s) => s.user?.locale)

  // El español está en el chunk de entrada, así que solo hay que esperar cuando
  // el idioma es otro. Mostrar la app en español y saltar a inglés medio segundo
  // después es peor que un spinner corto.
  const [catalogoListo, setCatalogoListo] = useState(locale === BASE_LOCALE)

  useEffect(() => {
    let vigente = true
    if (locale === BASE_LOCALE) { setCatalogoListo(true); return }
    setCatalogoListo(false)
    cargarCatalogo(locale)
      .catch((err) => console.error('[i18n] no se pudo cargar el catálogo', err))
      // Aunque falle: con el respaldo en español la aplicación es usable, y
      // quedarse en el spinner para siempre no lo es.
      .finally(() => { if (vigente) setCatalogoListo(true) })
    return () => { vigente = false }
  }, [locale])

  // Espejo local de los textos personalizados. Sin esto habría que elegir entre
  // esperar una consulta antes de pintar, o ver saltar los textos pisados.
  useEffect(() => {
    if (overridesDesactivados()) { setOverrides({}); return }
    setOverrides(leerOverridesEspejados(locale))
  }, [locale, setOverrides])

  // La preferencia del servidor gana, cuando llega.
  useEffect(() => {
    if (userTheme && userTheme !== themeId) setThemeId(userTheme)
  }, [userTheme, themeId, setThemeId])

  // Mientras nadie eligió, el panel sigue al sistema operativo EN VIVO: quien
  // tiene el cambio automático al atardecer lo ve pasar sin recargar. Ni se
  // suscribe cuando hay una elección explícita o una preferencia de cuenta,
  // porque entonces `auto` es falso y no hay nada a qué seguir.
  useEffect(() => {
    if (!auto) return
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (!mq) return
    const alCambiar = () => sincronizarConElSistema()
    mq.addEventListener('change', alCambiar)
    return () => mq.removeEventListener('change', alCambiar)
  }, [auto, sincronizarConElSistema])

  useEffect(() => {
    if (userLocale && userLocale !== locale) setLocale(userLocale as 'es' | 'en')
  }, [userLocale, locale, setLocale])

  // `<html lang>` para los lectores de pantalla y para el corrector del
  // navegador. `index.html` trae `es` como valor inicial y acá se pisa, igual
  // que ya se hace con `document.title`.
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  const theme = useMemo(() => getTheme(themeId, locale), [themeId, locale])

  return (
    <ThemeProvider theme={theme}>
      {/* `enableColorScheme` hace que las barras de scroll y los controles
          nativos del navegador sigan al modo del tema. Sin esto, en los seis
          temas oscuros la barra de scroll queda blanca. */}
      <CssBaseline enableColorScheme />
      {catalogoListo
        ? children
        : (
          <Box sx={{ display: 'grid', placeItems: 'center', minHeight: '100vh' }}>
            <CircularProgress />
          </Box>
          )}
    </ThemeProvider>
  )
}
