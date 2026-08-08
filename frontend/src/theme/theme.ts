import { createTheme } from '@mui/material/styles'
// Habilita las claves de MUI X en `components` sin esto TypeScript no conoce
// `MuiDataGrid` dentro de createTheme.
import type {} from '@mui/x-data-grid/themeAugmentation'

/**
 * Lenguaje visual de la consola de Google Cloud.
 *
 * Los valores no son aproximaciones: son los de la consola real (azul #1A73E8,
 * texto #202124 / #5F6368, bordes #DADCE0, fondo #F8F9FA). Todo lo que sea
 * color o densidad se define ACA y no en las paginas: cada gris hardcodeado en
 * un componente es un lugar donde el rediseño se despeina despues.
 */

export const GCP = {
  blue: '#1A73E8',
  blueDark: '#1765CC',
  border: '#DADCE0',
  surface: '#F8F9FA',
  textPrimary: '#202124',
  textSecondary: '#5F6368',
  green: '#1E8E3E',
  red: '#D93025',
  yellow: '#F9AB00'
} as const

export const theme = createTheme({
  palette: {
    primary: { main: GCP.blue, dark: GCP.blueDark },
    success: { main: GCP.green },
    error: { main: GCP.red },
    warning: { main: GCP.yellow },
    background: { default: GCP.surface, paper: '#FFFFFF' },
    text: { primary: GCP.textPrimary, secondary: GCP.textSecondary },
    divider: GCP.border
  },
  shape: { borderRadius: 8 },
  typography: {
    fontFamily: '"Google Sans", Roboto, Arial, sans-serif',
    h5: { fontSize: 22, fontWeight: 400, color: GCP.textPrimary },
    h6: { fontSize: 18, fontWeight: 500 },
    // GCP escribe TODOS los botones en mayusculas: CREAR, CANCELAR, MOSTRAR
    // OPCIONES AVANZADAS. Es el cambio de una linea que mas acerca el resultado.
    button: { textTransform: 'uppercase', fontWeight: 500, letterSpacing: 0.25 }
  },
  components: {
    MuiCard: {
      defaultProps: { variant: 'outlined' },
      styleOverrides: { root: { borderColor: GCP.border, boxShadow: 'none' } }
    },
    MuiPaper: {
      styleOverrides: {
        root: { backgroundImage: 'none' },
        outlined: { borderColor: GCP.border }
      }
    },
    MuiAppBar: {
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
      styleOverrides: { root: { borderColor: GCP.border } }
    },
    MuiTooltip: {
      styleOverrides: {
        tooltip: { backgroundColor: '#3C4043', fontSize: 12, borderRadius: 4 }
      }
    },
    MuiDataGrid: {
      styleOverrides: {
        root: {
          border: `1px solid ${GCP.border}`,
          '--DataGrid-rowBorderColor': GCP.border
        },
        columnHeaders: { backgroundColor: '#FFFFFF' },
        columnHeaderTitle: { fontWeight: 500, color: GCP.textSecondary, fontSize: 13 }
      }
    }
  }
})
