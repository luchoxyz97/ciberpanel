import { Component, type ErrorInfo, type ReactNode } from 'react'
import { Alert, AlertTitle, Box, Button, Stack, Typography } from '@mui/material'
// Es un class component: no puede usar el hook, así que va la variante imperativa.
import { tRaw } from '../i18n/t'

/**
 * Red de contención para los errores de renderizado.
 *
 * Sin esto, **cualquier** excepción dentro de un componente desmonta el árbol
 * entero y el usuario se queda mirando una pantalla en blanco, sin un mensaje,
 * sin un botón y sin forma de saber que la solución es recargar. Pasó de verdad:
 * un `.map` sobre algo que no era un arreglo dejó la pantalla de Soporte vacía,
 * y el único indicio estaba en la consola del navegador.
 *
 * Lo que aporta no es arreglar el error —eso se arregla en el código— sino que
 * el fallo sea **visible y recuperable**: se nombra la pantalla, se ofrece
 * reintentar sin recargar toda la aplicación, y el detalle técnico queda a un
 * clic para poder reportarlo.
 *
 * Es una clase porque `componentDidCatch` no tiene equivalente en hooks; es la
 * única parte de React que todavía lo exige.
 */

interface Props {
  children: ReactNode
  /** Cambia cuando cambia la ruta: reinicia el error al navegar. */
  resetKey?: string
}

interface State {
  error: Error | null
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError (error: Error): State {
    return { error }
  }

  componentDidCatch (error: Error, info: ErrorInfo) {
    // A la consola con el árbol de componentes: es lo que permite ubicar el
    // origen, que el mensaje del error por sí solo no da.
    console.error('[ui] error de renderizado:', error, info.componentStack)
  }

  componentDidUpdate (prev: Props) {
    // Navegar a otra pantalla limpia el error. Sin esto, un error en una ruta
    // dejaría el cartel puesto para siempre y el panel quedaría inutilizable
    // aunque el resto funcione.
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null })
    }
  }

  render () {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <Box sx={{ p: 3 }}>
        <Alert
          severity="error"
          action={<Button color="inherit" size="small" onClick={() => this.setState({ error: null })}>{tRaw('common.actions.retry')}</Button>}
        >
          <AlertTitle>{tRaw('common.errors.renderTitle')}</AlertTitle>
          <Stack spacing={1}>
            <Typography variant="body2">
              {tRaw('common.errors.renderBody')}
            </Typography>
            <Box
              component="details"
              sx={{ fontSize: 12, fontFamily: 'monospace', color: 'text.secondary' }}
            >
              <Box component="summary" sx={{ cursor: 'pointer' }}>{tRaw('common.errors.technicalDetail')}</Box>
              {error.message}
            </Box>
          </Stack>
        </Alert>
      </Box>
    )
  }
}
