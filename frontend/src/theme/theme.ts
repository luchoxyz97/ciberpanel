import { createTheme, alpha, type Theme } from '@mui/material/styles'
import { esES, enUS } from '@mui/material/locale'
// Habilita las claves de MUI X en `components`: sin esto TypeScript no conoce
// `MuiDataGrid` dentro de createTheme.
import type {} from '@mui/x-data-grid/themeAugmentation'
import { CONSOLE_TOKENS, themeDef, type ThemeDef, type ThemeId } from './catalog'

/**
 * Fábrica de temas.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ UNA FÁBRICA Y NO `colorSchemes` / CSS vars
 * ------------------------------------------------------------------------
 *
 * `colorSchemes` de MUI existe para alternar entre **dos** modos siguiendo al
 * sistema operativo. Acá hay siete temas y seis son oscuros: esa maquinaria no
 * compra nada, y trae dos costos concretos. Uno, `theme.vars.*` son `var()` de
 * CSS mientras que `theme.palette.*` son colores reales, así que `alpha()` pasa
 * a tener dos formas de leer lo mismo y mezclarlas rompe en silencio. Dos, el
 * combo `cssVariables` + DataGrid v7.29 no está verificado, y la grilla es
 * central en cinco pantallas.
 *
 * Los temas se cachean en un `Map`: `createTheme` no es gratis y el usuario
 * cambia de tema mucho menos de lo que React vuelve a renderizar.
 */

const cache = new Map<string, Theme>()

/**
 * El tinte del banner de credenciales sobre la superficie del tema.
 *
 * En claro los valores son literales —los mismos que tenía el componente, así
 * que no cambia ni un píxel— y en los oscuros se derivan del `warning` con
 * transparencia, que es lo que hace que el cartel siga leyéndose como una
 * advertencia sin ser un rectángulo lechoso.
 */
function bannerDe (def: ThemeDef) {
  const b = def.tokens.banner
  if (def.mode === 'light') return b
  return {
    bg: alpha(b.bg, 0.14),
    border: b.border,
    headerBg: b.headerBg,
    headerText: b.headerText,
    text: b.text,
    textMuted: alpha(b.textMuted, 0.7),
    fieldBg: alpha(b.fieldBg, 0.1),
    accent: b.accent
  }
}

export function buildTheme (def: ThemeDef, locale: 'es' | 'en' = 'es'): Theme {
  const t = def.tokens

  return createTheme({
    palette: {
      // La línea de mayor palanca del archivo: con `dark`, MUI recalcula solo
      // `action.*`, `text.disabled`, los ripples y el fondo de los menús.
      mode: def.mode,
      primary: { main: t.primary, dark: t.primaryDark, contrastText: t.primaryContrast },
      secondary: { main: t.secondary },
      success: { main: t.success },
      error: { main: t.error },
      warning: { main: t.warning, contrastText: t.warningContrast },
      info: { main: t.info },
      background: { default: t.default, paper: t.paper },
      text: { primary: t.textPrimary, secondary: t.textSecondary },
      divider: t.divider,
      // Tokens propios. Ver `augmentation.d.ts` y el encabezado de `catalog.ts`.
      appBar: { main: t.appBar, contrastText: t.appBarContrast },
      tooltip: { main: t.tooltip, contrastText: t.tooltipContrast },
      banner: bannerDe(def),
      console: { ...CONSOLE_TOKENS }
    },
    shape: { borderRadius: 8 },
    typography: {
      fontFamily: '"Google Sans", Roboto, Arial, sans-serif',
      // SIN `color`. Un color dentro de `typography` pisa a `text.primary` en
      // TODOS los temas, así que en los oscuros dejaba los títulos en gris
      // carbón sobre fondo negro. En claro no cambia nada: `text.primary` vale
      // exactamente el mismo `#202124` que estaba escrito acá.
      h5: { fontSize: 22, fontWeight: 400 },
      h6: { fontSize: 18, fontWeight: 500 },
      // GCP escribe TODOS los botones en mayusculas: CREAR, CANCELAR, MOSTRAR
      // OPCIONES AVANZADAS. Es el cambio de una linea que mas acerca el resultado.
      button: { textTransform: 'uppercase', fontWeight: 500, letterSpacing: 0.25 }
    },
    components: {
      MuiCard: {
        defaultProps: { variant: 'outlined' },
        styleOverrides: {
          root: ({ theme }) => ({ borderColor: theme.palette.divider, boxShadow: 'none' })
        }
      },
      MuiPaper: {
        styleOverrides: {
          root: { backgroundImage: 'none' },
          outlined: ({ theme }) => ({ borderColor: theme.palette.divider })
        }
      },
      MuiAppBar: {
        // Con el default (`false`), MUI mete `applyStyles('dark', {
        // backgroundColor: null })` y la barra queda dependiendo de que Emotion
        // descarte los `null`. Funciona, pero por accidente. En `true` produce
        // el mismo CSS sin la rama condicional.
        defaultProps: { enableColorOnDark: true },
        styleOverrides: { root: { boxShadow: 'none' } }
      },
      MuiButton: {
        defaultProps: { disableElevation: true },
        styleOverrides: { root: { borderRadius: 4, paddingInline: 16 } }
      },
      MuiTextField: {
        defaultProps: { variant: 'outlined', size: 'small' }
      },
      MuiDialog: {
        styleOverrides: { paper: { borderRadius: 8 } }
      },
      MuiDialogTitle: {
        styleOverrides: { root: { fontSize: 18, fontWeight: 500 } }
      },
      MuiTableCell: {
        styleOverrides: {
          root: ({ theme }) => ({ borderColor: theme.palette.divider })
        }
      },
      MuiTooltip: {
        styleOverrides: {
          tooltip: ({ theme }) => ({
            backgroundColor: theme.palette.tooltip.main,
            color: theme.palette.tooltip.contrastText,
            fontSize: 12,
            borderRadius: 4
          })
        }
      },
      MuiDataGrid: {
        styleOverrides: {
          root: ({ theme }) => ({
            border: `1px solid ${theme.palette.divider}`,
            '--DataGrid-rowBorderColor': theme.palette.divider
          }),
          columnHeaders: ({ theme }) => ({ backgroundColor: theme.palette.background.paper }),
          columnHeaderTitle: ({ theme }) => ({
            fontWeight: 500, color: theme.palette.text.secondary, fontSize: 13
          })
        }
      }
    }
  }, locale === 'es' ? esES : enUS)
}

/** El tema por id, cacheado. El id desconocido cae al default. */
export function getTheme (id: ThemeId | string | null | undefined, locale: 'es' | 'en' = 'es'): Theme {
  const def = themeDef(id)
  const clave = `${def.id}:${locale}`
  let tema = cache.get(clave)
  if (!tema) {
    tema = buildTheme(def, locale)
    cache.set(clave, tema)
  }
  return tema
}
