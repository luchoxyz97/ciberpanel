import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AppBar, Avatar, Box, Divider, IconButton, ListItemIcon, Menu, MenuItem,
  Toolbar, Typography
} from '@mui/material'
import PersonIcon from '@mui/icons-material/PersonOutline'
import LogoutIcon from '@mui/icons-material/LogoutOutlined'
import DashboardIcon from '@mui/icons-material/SpaceDashboardOutlined'
import ScheduleIcon from '@mui/icons-material/ScheduleOutlined'
import { useQuery } from '@tanstack/react-query'
import { PanelBrand } from '../../shared/PanelBrand'
import { useAuthStore } from '../../auth/store'
import { authApi } from '../../api/endpoints'
import { ciberApi } from '../../api/ciber'
import { resetAppQueries } from '../../app/queryClient'

/**
 * La barra de la pantalla del cliente.
 *
 * Es la MISMA que la del login — marca a la izquierda, `color="appBar"`,
 * `position="fixed"` con su espaciador — y eso es deliberado: quien viene de
 * registrarse tiene que reconocer que sigue en el mismo lugar. Una pantalla sin
 * barra después de tres con barra se lee como que algo salió mal.
 *
 * Lo que cambia es la derecha: acá hay sesión, así que en vez de los selectores
 * de idioma y tema va la cuenta — mirar el perfil, cambiar la contraseña,
 * cerrar sesión. Sin esto, alguien que entra a `/ciber` no tiene forma de salir
 * ni de tocar su cuenta: la pantalla del cliente no tiene menú lateral a
 * propósito, y sin la barra queda encerrado.
 *
 * No se reusó `PublicLayout` tal cual porque aquel centra un `Paper` con un
 * título — el molde de un formulario — y esta pantalla es un botón grande y un
 * reloj. Compartir el marco entero habría metido la pantalla del cliente
 * adentro de una tarjeta que no le sirve.
 */
export function BarraDelCiber () {
  const navigate = useNavigate()
  const user = useAuthStore((s) => s.user)
  const clear = useAuthStore((s) => s.clear)
  const refreshToken = useAuthStore((s) => s.refreshToken)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const [menu, setMenu] = useState<null | HTMLElement>(null)

  // El tiempo a favor, en la barra y no escondido en una pantalla: es el dato
  // que decide si alguien puede empezar una sesión ahora, y tenerlo que ir a
  // buscar es tenerlo que recordar. Se refresca solo porque baja mientras se
  // usa la máquina.
  const saldo = useQuery({
    queryKey: ['ciber', 'saldo'],
    queryFn: ciberApi.saldo,
    refetchInterval: 30_000
  })

  async function cerrarSesion () {
    if (refreshToken) await authApi.logout(refreshToken).catch(() => {})
    clear()
    // Los tokens se van del `sessionStorage`, pero la sesión y el saldo siguen
    // en la caché: sin esto, quien entre con otra cuenta en esta misma pestaña
    // los ve por un instante.
    resetAppQueries()
    navigate('/login')
  }

  const inicial = (user?.full_name || user?.email || '?').trim().charAt(0).toUpperCase()

  return (
    <>
      <AppBar position="fixed" color="appBar" sx={{ zIndex: (t) => t.zIndex.drawer + 1 }}>
        <Toolbar sx={{ gap: 1 }}>
          <PanelBrand />
          <Box sx={{ flexGrow: 1 }} />

          {/* Los minutos a favor. `0` también se muestra: saber que no queda
              nada es tan útil como saber cuánto queda, y esconderlo deja a
              alguien apretando un botón que no va a andar. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mr: 1 }}>
            <ScheduleIcon sx={{ fontSize: 18, opacity: 0.9 }} />
            <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
              {saldo.data ? `${saldo.data.minutos} min` : '—'}
            </Typography>
          </Box>

          <IconButton onClick={(e) => setMenu(e.currentTarget)} size="small" sx={{ ml: 1 }}>
            <Avatar sx={{ width: 32, height: 32, fontSize: 15 }}>{inicial}</Avatar>
          </IconButton>
        </Toolbar>
      </AppBar>

      <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        <Box sx={{ px: 2, py: 1 }}>
          <Typography variant="body2" fontWeight={500}>{user?.full_name}</Typography>
          <Typography variant="caption" color="text.secondary">{user?.email}</Typography>
        </Box>
        <Divider />

        <MenuItem onClick={() => { setMenu(null); navigate('/profile') }}>
          <ListItemIcon><PersonIcon fontSize="small" /></ListItemIcon>
          Mi cuenta
        </MenuItem>

        {/* Sólo para quien administra: para un cliente el panel no existe. */}
        {hasPermission('vms.read.all') && (
          <MenuItem onClick={() => { setMenu(null); navigate('/') }}>
            <ListItemIcon><DashboardIcon fontSize="small" /></ListItemIcon>
            Ir al panel
          </MenuItem>
        )}

        <Divider />
        <MenuItem onClick={() => { setMenu(null); cerrarSesion() }}>
          <ListItemIcon><LogoutIcon fontSize="small" /></ListItemIcon>
          Cerrar sesión
        </MenuItem>
      </Menu>

      {/* Espaciador: la barra es `fixed`, igual que en el login. */}
      <Toolbar />
    </>
  )
}
