import { type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { Box, Button, CircularProgress, Stack, Typography } from '@mui/material'
import { useAuthStore, peekLogoutReason } from './store'
import { useAuthSync } from './useAuthMe'
import { useT } from '../i18n/t'

/**
 * Un usuario sin `permissions` no sirve: `hasPermission()` devolvería `false`
 * para todo y la UI escondería hasta el botón de crear una VM. Se trata igual
 * que "no hay usuario": no alcanza para pintar, hay que esperar a `/auth/me`.
 *
 * Esto además repara solo las sesiones viejas que quedaron guardadas en
 * `sessionStorage` sin permisos, sin obligar a cerrar sesión a mano.
 */
function isComplete (user: { permissions?: string[] } | null): boolean {
  return Boolean(user && Array.isArray(user.permissions))
}

function FullScreen ({ children }: { children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
      {children}
    </Box>
  )
}

export function AuthGuard ({ children }: { children: ReactNode }) {
  const t = useT()
  const accessToken = useAuthStore((s) => s.accessToken)
  const user = useAuthStore((s) => s.user)
  const location = useLocation()
  const { isPending, isError, refetch } = useAuthSync()

  // Sin token no hay nada que reconciliar. También es la salida de la
  // expulsión: el cliente HTTP hace `clear()` y la redirección ocurre acá sola.
  // El motivo se lee sin consumirlo: quien fue suspendido va a su pantalla, que
  // es la que después lo consume.
  if (!accessToken) {
    if (peekLogoutReason() === 'suspended') return <Navigate to="/suspended" replace />
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  // El spinner de pantalla completa queda SOLO para el arranque sin foto
  // utilizable: sesión iniciada en otra pestaña, `sessionStorage` limpiado, o
  // una sesión vieja guardada sin permisos. Con foto en mano se pinta al toque
  // y la reconciliación pasa por detrás -- un spinner en cada F5 sería un
  // precio absurdo por un dato que casi siempre no cambió.
  if (!isComplete(user)) {
    if (isPending) {
      return <FullScreen><CircularProgress /></FullScreen>
    }
    if (isError) {
      // No se cierra la sesión: si el motivo fuera la cuenta o el token, el
      // cliente HTTP ya habría hecho `clear()` y estaríamos en `/login`. Lo que
      // queda acá es la red, y por un corte de un segundo no se echa a nadie.
      return (
        <FullScreen>
          <Stack spacing={2} alignItems="center">
            <Typography color="text.secondary">{t('common.errors.noServer')}</Typography>
            <Button variant="outlined" onClick={() => refetch()}>{t('common.actions.retry')}</Button>
          </Stack>
        </FullScreen>
      )
    }
  }

  return <>{children}</>
}

export function PermissionGuard ({ perm, children }: { perm: string, children: ReactNode }) {
  const hasPermission = useAuthStore((s) => s.hasPermission)
  // A `/panel` y no a `/`: `/` es la pagina de venta desde que la direccion
  // principal es la puerta del negocio, y a quien ya entro y le falta UN
  // permiso no se lo manda a la vidriera --- se lo manda a su tablero.
  if (!hasPermission(perm)) return <Navigate to="/panel" replace />
  return <>{children}</>
}
