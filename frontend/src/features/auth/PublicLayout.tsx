import type { ReactNode } from 'react'
import { AppBar, Box, Container, GlobalStyles, Grid2 as Grid, Link, Paper, Stack, Toolbar, Typography } from '@mui/material'
import { usePanelName } from '../../app/usePanelName'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { Trans } from '../../i18n/Trans'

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
 *
 * `aside` es opcional y lo usa **solo el registro**, para el panel de
 * beneficios. Se resolvió acá y no con un layout aparte porque el marco lo
 * comparten cinco pantallas: duplicarlo para que una tenga una columna al lado
 * habría dejado dos copias de la barra, del captcha y del centrado, y la copia
 * es lo que se desincroniza. Sin `aside` el resultado es idéntico al de antes
 * —misma `Container maxWidth="sm"`, mismo `Paper`—, así que las otras cuatro no
 * se enteran.
 */
export function PublicLayout ({ icon, title, children, aside }: {
  icon?: ReactNode
  title: string
  children: ReactNode
  aside?: ReactNode
}) {
  const panelName = usePanelName()
  // Acá y no en cada formulario: las cinco pantallas públicas comparten este
  // marco, así que la atribución de Google y el precargado del script se
  // resuelven una sola vez. `activo` es `false` cuando no hay captcha
  // configurado, y entonces no se muestra nada ni se pide nada a Google.
  const captcha = useRecaptcha()

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      {/* Google permite ocultar su insignia siempre que la atribución aparezca
          en el formulario. Es lo que va abajo: sin esa leyenda, esconderla
          incumple sus términos. */}
      {captcha.activo && (
        <GlobalStyles styles={{ '.grecaptcha-badge': { visibility: 'hidden' } }} />
      )}
      <AppBar position="fixed" color="appBar" sx={{ zIndex: (t) => t.zIndex.drawer + 1 }}>
        <Toolbar>
          <Typography variant="h6" noWrap sx={{ fontWeight: 400 }}>{panelName}</Typography>
        </Toolbar>
      </AppBar>
      {/* Espaciador: la barra es `fixed`. */}
      <Toolbar />

      <Box sx={{ display: 'flex', alignItems: 'center', minHeight: 'calc(100vh - 64px)', py: 4 }}>
        <Container maxWidth={aside ? 'md' : 'sm'}>
          <Grid container spacing={4} alignItems="center">
            <Grid size={{ xs: 12, md: aside ? 7 : 12 }}>
              <Paper variant="outlined" sx={{ p: { xs: 3, sm: 4 } }}>
                <Stack spacing={2.5}>
                  <Stack direction="row" spacing={1.5} alignItems="center">
                    {icon}
                    <Typography variant="h5" color="primary">{title}</Typography>
                  </Stack>
                  {children}

                  {captcha.activo && (
                    <Typography variant="caption" color="text.secondary" sx={{ mt: 1 }}>
                      <Trans
                        k="auth.captcha.notice"
                        c={{
                          privacy: <Link href="https://policies.google.com/privacy" target="_blank" rel="noopener" />,
                          terms: <Link href="https://policies.google.com/terms" target="_blank" rel="noopener" />
                        }}
                      />
                    </Typography>
                  )}
                </Stack>
              </Paper>
            </Grid>

            {/* En pantalla chica esto queda DEBAJO del formulario, no oculto: el
                argumento por el que alguien se registra sirve igual en el
                teléfono, y esconderlo ahí es esconderlo para la mitad de la
                gente. El orden lo da el DOM, sin `order` explícito. */}
            {aside && (
              <Grid size={{ xs: 12, md: 5 }}>{aside}</Grid>
            )}
          </Grid>
        </Container>
      </Box>
    </Box>
  )
}
