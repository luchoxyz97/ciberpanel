import type { PaletteColor, PaletteColorOptions } from '@mui/material/styles'

/**
 * Tokens propios de la paleta.
 *
 * Sin esto, TypeScript no acepta `theme.palette.appBar` ni
 * `<AppBar color="appBar">`, aunque en runtime funcionen: MUI genera una
 * variante de color por cada entrada de la paleta que tenga `main` y
 * `contrastText`, pero los tipos son cerrados y hay que abrirlos a mano.
 *
 * El archivo es `.d.ts` con `export {}` para que TypeScript lo trate como
 * módulo; sin el export, los `declare module` se interpretan como declaraciones
 * globales y no se aplican.
 */

export interface BannerTokens {
  bg: string
  border: string
  headerBg: string
  headerText: string
  text: string
  textMuted: string
  fieldBg: string
  accent: string
}

export interface ConsoleTokens {
  canvas: string
  terminal: string
  surface: string
  muted: string
}

declare module '@mui/material/styles' {
  interface Palette {
    appBar: PaletteColor
    tooltip: PaletteColor
    banner: BannerTokens
    console: ConsoleTokens
  }
  interface PaletteOptions {
    appBar?: PaletteColorOptions
    tooltip?: PaletteColorOptions
    banner?: BannerTokens
    console?: ConsoleTokens
  }
}

declare module '@mui/material/AppBar' {
  interface AppBarPropsColorOverrides {
    appBar: true
  }
}

export {}
