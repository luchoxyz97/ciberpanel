import type { ReactNode } from 'react'
import { AppBar, Box, Container, Paper, Stack, Toolbar, Typography } from '@mui/material'
import { usePanelName } from '../../app/usePanelName'

/**
 * El marco de las pantallas sin sesión: registro, verificación, recuperación.
 *
 * Sale del molde que ya tenía `SuspendedPage` —barra propia, `Container` chico,
 * `Paper` outlined— y existe para que las cinco pantallas nuevas no repitan
 * cincuenta líneas de layout cada una.
 *
 * `color="appBar"` y no `"primary"`: la barra usa texto claro por `inherit`, y
 * en los temas oscuros el `primary` es un color vivo sobre el que ese texto no
 * se lee. El token `appBar` vale lo mismo que `primary` en el tema claro, así
 * que ahí no cambia nada.
 */
export function PublicLayout ({ icon, title, children }: {
  icon?: ReactNode
  title: string
  children: ReactNode
}) {
  const panelName = usePanelName()

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      <AppBar position="fixed" color="appBar" sx={{ zIndex: (t) => t.zIndex.drawer + 1 }}>
        <Toolbar>
          <Typography variant="h6" noWrap sx={{ fontWeight: 400 }}>{panelName}</Typography>
        </Toolbar>
      </AppBar>
      {/* Espaciador: la barra es `fixed`. */}
      <Toolbar />

      <Box sx={{ display: 'flex', alignItems: 'center', minHeight: 'calc(100vh - 64px)', py: 4 }}>
        <Container maxWidth="sm">
          <Paper variant="outlined" sx={{ p: { xs: 3, sm: 4 } }}>
            <Stack spacing={2.5}>
              <Stack direction="row" spacing={1.5} alignItems="center">
                {icon}
                <Typography variant="h5" color="primary">{title}</Typography>
              </Stack>
              {children}
            </Stack>
          </Paper>
        </Container>
      </Box>
    </Box>
  )
}
