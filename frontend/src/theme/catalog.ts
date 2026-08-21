/**
 * Catálogo de temas: los datos, sin ninguna dependencia de MUI.
 *
 * Está separado de `theme.ts` a propósito. Acá viven los colores y nada más, así
 * que se puede importar desde donde sea —el selector del perfil, un script de
 * verificación de contraste— sin arrastrar `createTheme` ni el chunk de MUI.
 *
 * ------------------------------------------------------------------------
 * `mode` ES LA LÍNEA DE MAYOR PALANCA DE TODO EL ARCHIVO
 * ------------------------------------------------------------------------
 *
 * Con `mode: 'dark'`, MUI recalcula solo `action.hover`, `action.selected`,
 * `action.disabled`, `text.disabled`, el fondo de `Menu` y `Popover`, los
 * ripples y los estados de `ListItemButton`. Eso es la mitad del panel sin
 * escribir un color.
 *
 * ------------------------------------------------------------------------
 * LOS CUATRO TOKENS PROPIOS
 * ------------------------------------------------------------------------
 *
 * `appBar`  — desacoplado de `primary`. `AppShell` y `SuspendedPage` asumen que
 *             la barra tiene fondo oscuro (texto e íconos blancos por
 *             `inherit`), así que una paleta con `primary` claro la dejaría
 *             ilegible. En el tema claro vale lo mismo que `primary` —cero
 *             cambio visual— y en los oscuros vale la superficie.
 *
 * `tooltip` — estaba fijo en `#3C4043`, que sobre un fondo `#191330` desaparece.
 *             En los oscuros se invierte (claro sobre oscuro), que es lo que
 *             hace Material.
 *
 * `banner`  — el cartel de credenciales. NO es una excepción legítima: significa
 *             "peligro, esto se muestra una sola vez", y ese significado tiene
 *             que sobrevivir a los siete temas. Sobre `#191330`, el `#FEF7E0`
 *             original es un rectángulo blanco lechoso.
 *
 * `console` — el visor gráfico y la terminal. Es una excepción de **valor**, no de
 *             ubicación: el marco tiene que quedar oscuro para que lo único
 *             brillante sea la pantalla del huésped, y el visor y xterm reciben
 *             strings crudos que no saben nada de MUI. Los valores son los
 *             mismos en los siete temas, pero viven acá y no desperdigados.
 *
 * ------------------------------------------------------------------------
 * CONTRASTE
 * ------------------------------------------------------------------------
 *
 * Los seis temas oscuros pasan AA (≥4.5) en las trece combinaciones que importan,
 * incluidas las superficies compuestas: la píldora del menú activo
 * (`alpha(primary,.12)` sobre `paper`) y el cuerpo del banner
 * (`alpha(warning,.14)`).
 *
 * `gcp-light` conserva tres valores por debajo de AA que ya están en producción
 * —primary sobre el fondo 4,27; success sobre blanco 4,21; warning 1,93—. Son
 * los colores reales de Google Cloud: "arreglarlos" sería cambiar el tema que
 * hoy funciona, que es otra decisión y no esta.
 */

export type ThemeId =
  | 'gcp-light'
  | 'gcp-dark'
  | 'neon-violet'
  | 'matrix'
  | 'synthwave'
  | 'ember'
  | 'ice'

export interface ThemeTokens {
  default: string
  paper: string
  textPrimary: string
  textSecondary: string
  divider: string
  primary: string
  primaryDark: string
  primaryContrast: string
  secondary: string
  success: string
  error: string
  warning: string
  warningContrast: string
  info: string
  appBar: string
  appBarContrast: string
  tooltip: string
  tooltipContrast: string
  /** El cartel de credenciales. Ver el encabezado. */
  banner: {
    bg: string
    border: string
    headerBg: string
    headerText: string
    text: string
    textMuted: string
    fieldBg: string
    accent: string
  }
}

export interface ThemeDef {
  id: ThemeId
  /** Clave del catálogo, no el texto: este archivo no depende de i18n. */
  label: string
  /** Una línea para la tarjeta del selector. */
  hint: string
  mode: 'light' | 'dark'
  tokens: ThemeTokens
}

/** Idéntico en los siete temas: ver el encabezado. */
export const CONSOLE_TOKENS = {
  canvas: '#000000',
  terminal: '#0b0b0b',
  surface: '#202124',
  muted: '#9aa0a6'
} as const

/** Lo que comparten los seis oscuros, para no repetir el banner siete veces. */
function bannerOscuro (warning: string, warningContrast: string, textPrimary: string): ThemeTokens['banner'] {
  return {
    // `alpha()` no se puede usar acá (esto no depende de MUI), así que el tinte
    // se arma en `theme.ts`, donde sí. Estos son los ingredientes.
    bg: warning,
    border: warning,
    headerBg: warning,
    headerText: warningContrast,
    text: textPrimary,
    textMuted: textPrimary,
    fieldBg: textPrimary,
    accent: warning
  }
}

export const THEMES: readonly ThemeDef[] = [
  {
    id: 'gcp-light',
    label: 'profile.theme.gcplight.label',
    hint: 'profile.theme.gcplight.hint',
    mode: 'light',
    tokens: {
      // OJO: este valor está copiado en `index.html`, que pinta el fondo antes de
      // que baje el JavaScript y no puede leer este archivo. Si cambia acá, hay
      // que cambiarlo allá o vuelve el destello en la primera carga.
      default: '#F8F9FA',
      paper: '#FFFFFF',
      textPrimary: '#202124',
      textSecondary: '#5F6368',
      divider: '#DADCE0',
      primary: '#1A73E8',
      primaryDark: '#1765CC',
      primaryContrast: '#FFFFFF',
      secondary: '#5F6368',
      success: '#1E8E3E',
      error: '#D93025',
      warning: '#F9AB00',
      warningContrast: '#3C2E00',
      info: '#1A73E8',
      // Igual que `primary`: el tema claro no cambia ni un píxel.
      appBar: '#1A73E8',
      appBarContrast: '#FFFFFF',
      tooltip: '#3C4043',
      tooltipContrast: '#FFFFFF',
      // Los valores exactos que tiene hoy `CredentialsBanner`.
      banner: {
        bg: '#FEF7E0',
        border: '#F9AB00',
        headerBg: '#F9AB00',
        headerText: '#3C2E00',
        text: 'rgba(0,0,0,0.75)',
        textMuted: 'rgba(0,0,0,0.6)',
        fieldBg: 'rgba(0,0,0,0.06)',
        accent: '#8C6D00'
      }
    }
  },
  {
    id: 'gcp-dark',
    label: 'profile.theme.gcpdark.label',
    hint: 'profile.theme.gcpdark.hint',
    mode: 'dark',
    tokens: {
      // Copiado en `index.html` igual que el de `gcp-light`: son los dos fondos
      // que la detección automática puede elegir. Ver el comentario de allá.
      default: '#202124',
      paper: '#292A2D',
      textPrimary: '#E8EAED',
      textSecondary: '#9AA0A6',
      divider: '#3C4043',
      primary: '#8AB4F8',
      primaryDark: '#669DF6',
      primaryContrast: '#202124',
      secondary: '#9AA0A6',
      success: '#81C995',
      error: '#F28B82',
      warning: '#FDD663',
      warningContrast: '#202124',
      info: '#8AB4F8',
      appBar: '#292A2D',
      appBarContrast: '#E8EAED',
      tooltip: '#E8EAED',
      tooltipContrast: '#202124',
      banner: bannerOscuro('#FDD663', '#202124', '#E8EAED')
    }
  },
  {
    id: 'neon-violet',
    label: 'profile.theme.neonviolet.label',
    hint: 'profile.theme.neonviolet.hint',
    mode: 'dark',
    tokens: {
      default: '#0F0B1A',
      paper: '#191330',
      textPrimary: '#EDE7FF',
      textSecondary: '#A99CC9',
      divider: '#2E2450',
      primary: '#B388FF',
      primaryDark: '#9A6BFF',
      primaryContrast: '#150E28',
      secondary: '#FF7AC6',
      success: '#5BE49B',
      error: '#FF6B81',
      warning: '#FFC65C',
      warningContrast: '#2A1C00',
      info: '#7CD4FD',
      appBar: '#191330',
      appBarContrast: '#EDE7FF',
      tooltip: '#EDE7FF',
      tooltipContrast: '#191330',
      banner: bannerOscuro('#FFC65C', '#2A1C00', '#EDE7FF')
    }
  },
  {
    id: 'matrix',
    label: 'profile.theme.matrix.label',
    hint: 'profile.theme.matrix.hint',
    mode: 'dark',
    tokens: {
      default: '#0A0F0A',
      paper: '#111A12',
      textPrimary: '#D6F5D6',
      textSecondary: '#86AE8C',
      divider: '#1F3324',
      primary: '#4ADE80',
      primaryDark: '#22C55E',
      primaryContrast: '#06120A',
      secondary: '#56C8D8',
      success: '#4ADE80',
      error: '#FF6B6B',
      warning: '#E8C547',
      warningContrast: '#231C00',
      info: '#56C8D8',
      appBar: '#111A12',
      appBarContrast: '#D6F5D6',
      tooltip: '#D6F5D6',
      tooltipContrast: '#111A12',
      banner: bannerOscuro('#E8C547', '#231C00', '#D6F5D6')
    }
  },
  {
    id: 'synthwave',
    label: 'profile.theme.synthwave.label',
    hint: 'profile.theme.synthwave.hint',
    mode: 'dark',
    tokens: {
      default: '#0D0B26',
      paper: '#1A1140',
      textPrimary: '#FFE9F7',
      textSecondary: '#C39FBC',
      divider: '#3A1F52',
      primary: '#FF6AC1',
      primaryDark: '#E44FA8',
      primaryContrast: '#240B1E',
      secondary: '#4CC9F0',
      success: '#4DD6A8',
      error: '#FF5C7A',
      warning: '#FFD166',
      warningContrast: '#2B1E00',
      info: '#4CC9F0',
      appBar: '#1A1140',
      appBarContrast: '#FFE9F7',
      tooltip: '#FFE9F7',
      tooltipContrast: '#1A1140',
      banner: bannerOscuro('#FFD166', '#2B1E00', '#FFE9F7')
    }
  },
  {
    id: 'ember',
    label: 'profile.theme.ember.label',
    hint: 'profile.theme.ember.hint',
    mode: 'dark',
    tokens: {
      default: '#14100D',
      paper: '#1E1814',
      textPrimary: '#F5EDE4',
      textSecondary: '#B3A192',
      divider: '#35291F',
      primary: '#FF8A3D',
      primaryDark: '#E9701F',
      primaryContrast: '#1A0F06',
      secondary: '#FFC24B',
      success: '#7BC96F',
      error: '#FF6B5E',
      warning: '#FFC24B',
      warningContrast: '#2A1B00',
      info: '#6EC1E4',
      appBar: '#1E1814',
      appBarContrast: '#F5EDE4',
      tooltip: '#F5EDE4',
      tooltipContrast: '#1E1814',
      banner: bannerOscuro('#FFC24B', '#2A1B00', '#F5EDE4')
    }
  },
  {
    id: 'ice',
    label: 'profile.theme.ice.label',
    hint: 'profile.theme.ice.hint',
    mode: 'dark',
    tokens: {
      default: '#0B1220',
      paper: '#131C2E',
      textPrimary: '#E6EEF8',
      textSecondary: '#93A4BC',
      divider: '#253449',
      primary: '#38BDF8',
      primaryDark: '#0EA5E9',
      primaryContrast: '#06121C',
      secondary: '#A78BFA',
      success: '#34D399',
      error: '#FB7185',
      warning: '#FBBF24',
      warningContrast: '#231800',
      info: '#60A5FA',
      appBar: '#131C2E',
      appBarContrast: '#E6EEF8',
      tooltip: '#E6EEF8',
      tooltipContrast: '#131C2E',
      banner: bannerOscuro('#FBBF24', '#231800', '#E6EEF8')
    }
  }
]

export const DEFAULT_THEME_ID: ThemeId = 'gcp-light'

/**
 * El oscuro que hace pareja con el claro por defecto: es lo que se pinta cuando
 * nadie eligió nada todavía y el sistema operativo está en modo oscuro.
 *
 * `gcp-light` es el único `mode: 'light'` de los siete, así que la pareja no es
 * una preferencia: `gcp-dark` es literalmente el mismo tema de noche —lo dice su
 * propio `hint`—, mientras que los otros cinco son decisiones estéticas. Poner
 * cualquiera de esos como respaldo automático sería elegir por el usuario.
 *
 * Vive en el catálogo y no en el store para que la relación esté escrita UNA vez:
 * es el único vínculo entre dos temas, y desperdigarlo es cómo se termina con
 * `gcp-light` emparejado con un tema distinto en cada archivo que lo consulte.
 */
export const DEFAULT_DARK_THEME_ID: ThemeId = 'gcp-dark'

export function isThemeId (valor: unknown): valor is ThemeId {
  return typeof valor === 'string' && THEMES.some((t) => t.id === valor)
}

/**
 * El tema por id, con respaldo en el default.
 *
 * Nunca devuelve `undefined`: el id viene de la base y de `localStorage`, y un
 * valor que el frontend no conoce —una preferencia vieja, un tema que se quitó—
 * tiene que pintar el panel igual, no dejarlo en blanco.
 */
export function themeDef (id: unknown): ThemeDef {
  return THEMES.find((t) => t.id === id) || THEMES[0]
}
