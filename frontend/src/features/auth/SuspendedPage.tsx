import { useNavigate, Navigate } from 'react-router-dom'
import {
  AppBar, Box, Button, Container, Link, Paper, Stack, Toolbar, Typography
} from '@mui/material'
import BlockIcon from '@mui/icons-material/BlockOutlined'
import { useAuthStore, takeLogoutReason } from '../../auth/store'
import { usePublicSettings, usePanelName } from '../../app/usePanelName'
import { resetAppQueries } from '../../app/queryClient'
import { useT } from '../../i18n/t'

/**
 * La pantalla que ve una cuenta suspendida.
 *
 * Reemplaza al cartel amarillo que antes aparecía en el login, donde se perdía
 * entre los campos del formulario y dejaba al usuario mirando una casilla de
 * contraseña que ya no le iba a servir. Acá la respuesta ocupa la pantalla: la
 * cuenta está suspendida, las VMs siguen ahí, y hay a quién escribirle.
 *
 * Vive **fuera** del `AuthGuard` a propósito. Para cuando se llega, la sesión
 * ya está cerrada -- el cliente HTTP hace `clear()` apenas ve un
 * `ACCOUNT_SUSPENDED` -- así que un guard la rebotaría al login, que es justo
 * lo que se quiere evitar. No muestra ningún dato del usuario ni de sus VMs:
 * es un texto fijo, y por eso puede ser pública sin filtrar nada.
 */
export function SuspendedPage () {
  const t = useT()
  const navigate = useNavigate()
  const accessToken = useAuthStore((s) => s.accessToken)
  const clear = useAuthStore((s) => s.clear)
  const panelName = usePanelName()
  const settings = usePublicSettings()
  const supportEmail = settings.data?.support_email

  // Quien tiene sesión válida no tiene nada que hacer acá: si llegó escribiendo
  // la URL a mano, vuelve al panel.
  if (accessToken) return <Navigate to="/" replace />

  function cerrarSesion () {
    // La sesión ya está cerrada; esto limpia lo que haya quedado (incluido el
    // motivo, que se consume acá para que el login no repita el aviso) y vacía
    // la caché en memoria antes de volver.
    takeLogoutReason()
    clear()
    resetAppQueries()
    navigate('/login', { replace: true })
  }

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: 'background.default' }}>
      {/* La barra sola: sin cajón, sin buscador, sin saldo y sin menú de
          cuenta. Nada de eso tiene sentido para quien no puede operar. */}
      <AppBar position="fixed" color="appBar" sx={{ zIndex: (t) => t.zIndex.drawer + 1 }}>
        <Toolbar>
          <Typography variant="h6" noWrap sx={{ fontWeight: 400 }}>{panelName}</Typography>
        </Toolbar>
      </AppBar>
      {/* Espaciador: la barra es `fixed` y sin esto el contenido arranca debajo. */}
      <Toolbar />

      <Box sx={{ display: 'flex', alignItems: 'center', minHeight: 'calc(100vh - 64px)' }}>
        <Container maxWidth="sm">
          <Paper variant="outlined" sx={{ p: { xs: 3, sm: 4 } }}>
            <Stack spacing={2}>
              <Stack direction="row" spacing={1.5} alignItems="center">
                <BlockIcon color="primary" />
                <Typography variant="h5" color="primary">{t('auth.suspended.title')}</Typography>
              </Stack>

              <Typography variant="body1" color="text.secondary">
                Tu cuenta fue suspendida y por ahora no podés usar el panel. Tus máquinas
                virtuales no se borraron: siguen como estaban y vuelven a estar disponibles
                apenas se reactive la cuenta.
              </Typography>

              <Typography variant="body1" color="text.secondary">
                {supportEmail
                  ? <>Para saber el motivo o pedir la reactivación, escribinos a{' '}
                    <Link href={`mailto:${supportEmail}`}>{supportEmail}</Link>.</>
                  : 'Para saber el motivo o pedir la reactivación, contactá por correo a un administrador del panel.'}
              </Typography>

              <Box>
                <Button variant="contained" onClick={cerrarSesion}>{t('common.account.logout')}</Button>
              </Box>
            </Stack>
          </Paper>
        </Container>
      </Box>
    </Box>
  )
}
