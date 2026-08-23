import type { ReactNode } from 'react'
import { AppBar, Box, Container, GlobalStyles, Grid2 as Grid, Link, Paper, Stack, Toolbar, Typography } from '@mui/material'
import { FondoDelCiber } from '../../theme/ciber/FondoDelCiber'
import { NEON, TINTA, hexA, vidrio } from '../../theme/ciber/piezas'
import { PanelBrand } from '../../shared/PanelBrand'
import { PreferenciasPublicas } from './PreferenciasPublicas'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { Trans } from '../../i18n/Trans'

/**
 * El marco de las pantallas sin sesión: login, registro, verificación,
 * recuperación.
 *
 * Sale del molde que ya tenía `SuspendedPage` —barra propia, `Container` chico,
 * `Paper` outlined— y existe para que las seis pantallas no repitan cincuenta
 * líneas de layout cada una.
 *
 * **El login se mudó acá** y era la única pública que no lo usaba: tenía su
 * propio `Box` + `Container` + `Paper`, o sea una cuarta copia de la barra que
 * este archivo existe para no tener. Mudarlo es lo que le da el isotipo y los
 * selectores de idioma y tema; de paso hereda la atribución de Google y el
 * ocultado de la insignia de reCAPTCHA de más abajo, que le faltaban —llamaba a
 * `useRecaptcha()` sin renderizar ninguna de las dos cosas, así que la insignia
 * quedaba flotando sobre el formulario.
 *
 * La barra lleva ahora la marca a la izquierda y las preferencias a la derecha.
 * Los selectores viven acá y no en cada pantalla a propósito: las seis
 * comparten la política, y una segunda copia es lo que después se desincroniza.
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
export function PublicLayout ({ icon, title, children, aside, maxWidth }: {
  icon?: ReactNode
  title: string
  children: ReactNode
  aside?: ReactNode
  /**
   * Por defecto `md` con `aside` y `sm` sin él, que es lo que había. Lo pasa
   * solo el login, que era `xs` cuando tenía marco propio y no tiene por qué
   * ensancharse solo porque ahora comparte este.
   */
  maxWidth?: 'xs' | 'sm' | 'md'
}) {
  // Acá y no en cada formulario: las cinco pantallas públicas comparten este
  // marco, así que la atribución de Google y el precargado del script se
  // resuelven una sola vez. `activo` es `false` cuando no hay captcha
  // configurado, y entonces no se muestra nada ni se pide nada a Google.
  const captcha = useRecaptcha()

  return (
    /* La misma escenografía que la página de inicio, y por el mismo motivo: es
       la MISMA persona en el mismo momento. Alguien que viene de la portada y
       aprieta «entrar» no puede caer en una pantalla gris de otro producto ---
       ese salto se lee como que el enlace lo sacó del sitio. */
    <Box className="piel-ciber" sx={{ minHeight: '100vh' }}>
      <FondoDelCiber />
      {/* Google permite ocultar su insignia siempre que la atribución aparezca
          en el formulario. Es lo que va abajo: sin esa leyenda, esconderla
          incumple sus términos. */}
      {captcha.activo && (
        <GlobalStyles styles={{ '.grecaptcha-badge': { visibility: 'hidden' } }} />
      )}
      <AppBar
        position="fixed"
        elevation={0}
        sx={{
          zIndex: (t) => t.zIndex.drawer + 1,
          background: 'rgba(5,7,15,.72)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          borderBottom: `1px solid ${TINTA.borde}`,
          color: TINTA.texto
        }}
      >
        <Toolbar sx={{ gap: 1 }}>
          <PanelBrand />
          <Box sx={{ flexGrow: 1 }} />
          <PreferenciasPublicas />
        </Toolbar>
      </AppBar>
      {/* Espaciador: la barra es `fixed`. */}
      <Toolbar />

      <Box sx={{ display: 'flex', alignItems: 'center', minHeight: 'calc(100vh - 64px)', py: 4 }}>
        <Container maxWidth={maxWidth || (aside ? 'md' : 'sm')}>
          <Grid container spacing={4} alignItems="center">
            <Grid size={{ xs: 12, md: aside ? 7 : 12 }}>
              <Paper variant="outlined" sx={{ ...vidrio({ alto: true }), p: { xs: 3, sm: 4 } }}>
                <Stack spacing={2.5}>
                  <Stack direction="row" spacing={1.5} alignItems="center" sx={{ color: NEON.cian }}>
                    {icon}
                    <Typography variant="h5" sx={{ color: NEON.cian, fontWeight: 800, textShadow: `0 0 22px ${hexA(NEON.cian, .5)}` }}>{title}</Typography>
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
