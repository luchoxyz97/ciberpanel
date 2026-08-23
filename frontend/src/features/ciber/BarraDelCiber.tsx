import { useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
  AppBar, Box, Button, Divider, IconButton, ListItemIcon, Menu, MenuItem,
  Toolbar, Typography, alpha
} from '@mui/material'
import PersonIcon from '@mui/icons-material/PersonOutline'
import LogoutIcon from '@mui/icons-material/LogoutOutlined'
import DashboardIcon from '@mui/icons-material/SpaceDashboardOutlined'
import ScheduleIcon from '@mui/icons-material/ScheduleOutlined'
import ComputerIcon from '@mui/icons-material/ComputerOutlined'
import SupportIcon from '@mui/icons-material/SupportAgentOutlined'
import { useQuery } from '@tanstack/react-query'
import { PanelBrand } from '../../shared/PanelBrand'
import { UserAvatar } from '../../shared/UserAvatar'
import { useAuthStore } from '../../auth/store'
import { authApi } from '../../api/endpoints'
import { ciberApi } from '../../api/ciber'
import { resetAppQueries } from '../../app/queryClient'
import { useT } from '../../i18n/t'
import { NEON, TINTA, hexA } from '../../theme/ciber/piezas'

/**
 * La barra de la cara del cliente.
 *
 * ------------------------------------------------------------------------
 * NAVEGACIÓN HORIZONTAL, NO UN CAJÓN
 * ------------------------------------------------------------------------
 *
 * El panel usa una barra lateral. Acá hay tres destinos —la máquina, el soporte
 * y la cuenta— y una barra lateral para tres cosas es un cajón que hay que abrir
 * para descubrir que casi no tiene nada adentro. Van horizontales y a la vista.
 *
 * ------------------------------------------------------------------------
 * CÓMO ENTRA EN UN TELÉFONO
 * ------------------------------------------------------------------------
 *
 * En 360 px no entran marca + dos destinos + reloj + avatar en una sola línea, y
 * la salida fácil —esconderlos en un menú de hamburguesa— es exactamente lo que
 * no queremos. Así que la barra tiene **dos filas en el teléfono y una sola de
 * ahí para arriba**:
 *
 *   fila 1   marca · (destinos, sólo en sm+) · reloj · avatar
 *   fila 2   los destinos, sólo en xs
 *
 * La segunda fila **scrollea de costado** y no se apila: es la misma regla que
 * el resto del panel —tablas y pestañas scrollables— y evita que la barra crezca
 * en alto cada vez que aparece un destino nuevo. El scroll va sin barra visible
 * porque en un teléfono se arrastra con el dedo, no con la rueda.
 *
 * El reloj y el avatar NUNCA se van: son el saldo y la salida. Lo que se mueve
 * de fila son los destinos, que es lo que se puede leer en dos renglones sin
 * que nadie se pierda.
 */

// La clave y no el texto: la barra se traduce como todo lo demás. Con el texto
// escrito acá, el panel entero cambiaba de idioma menos estos dos botones.
const DESTINOS = [
  { a: '/ciber', clave: 'ciber.nav.myPc', icono: <ComputerIcon fontSize="small" />, exacto: true },
  { a: '/ciber/soporte', clave: 'ciber.nav.support', icono: <SupportIcon fontSize="small" />, exacto: false }
]

export function BarraDelCiber () {
  const t = useT()
  const navigate = useNavigate()
  const { pathname } = useLocation()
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

  const activo = (d: typeof DESTINOS[number]) =>
    d.exacto ? pathname === d.a : pathname.startsWith(d.a)

  const destinos = (
    <>
      {DESTINOS.map((d) => (
        <Button
          key={d.a}
          size="small"
          startIcon={d.icono}
          onClick={() => navigate(d.a)}
          sx={{
            flexShrink: 0,
            // Subrayado y no un color de fondo: el fondo compite con el de la
            // barra y en el tema oscuro casi no se ve.
            borderRadius: 0,
            borderBottom: '2px solid',
            borderColor: activo(d) ? NEON.cian : 'transparent',
            color: activo(d) ? NEON.cian : TINTA.textoTenue,
            textShadow: activo(d) ? `0 0 18px ${hexA(NEON.cian, .6)}` : 'none',
            opacity: 1,
            fontWeight: activo(d) ? 700 : 500,
            '&:hover': { color: NEON.cian, background: hexA(NEON.cian, .06) }
          }}
        >
          {t(d.clave)}
        </Button>
      ))}
    </>
  )

  return (
    <>
      {/* Vidrio y no un color plano: la barra flota sobre la ciudad, igual que
          en la portada. `elevation={0}` porque la separación la da el borde de
          abajo; una sombra encima de un fondo con foto se ve como una mancha. */}
      <AppBar
        position="fixed"
        elevation={0}
        sx={{
          zIndex: (t) => t.zIndex.drawer + 1,
          background: 'rgba(5,7,15,.74)',
          backdropFilter: 'blur(14px)',
          WebkitBackdropFilter: 'blur(14px)',
          borderBottom: `1px solid ${TINTA.borde}`,
          color: TINTA.texto
        }}
      >
        <Toolbar sx={{ gap: 1, minHeight: { xs: 56 } }}>
          <PanelBrand />

          {/* En pantalla ancha, los destinos van acá mismo, al lado de la marca:
              es donde los busca quien viene de un escritorio. */}
          <Box sx={{ display: { xs: 'none', sm: 'flex' }, gap: 0.5, ml: 2 }}>
            {destinos}
          </Box>

          <Box sx={{ flexGrow: 1 }} />

          {/* Los minutos a favor. `0` también se muestra: saber que no queda
              nada es tan útil como saber cuánto queda, y esconderlo deja a
              alguien apretando un botón que no va a andar. */}
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexShrink: 0 }}>
            <ScheduleIcon sx={{ fontSize: 18, color: NEON.cian }} />
            <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700, color: NEON.cian }}>
              {saldo.data ? t('ciber.nav.minutes', { n: saldo.data.minutos }) : '—'}
            </Typography>
          </Box>

          {/* `UserAvatar` y no un `<Avatar>` con la inicial escrita a mano: es
              el que sabe de `avatar_key` y de la URL de la foto. Escrito a mano
              acá, la barra del cliente mostraba SIEMPRE la inicial aunque la
              persona tuviera foto puesta —y cambiarla en «Mi cuenta» no hacía
              nada visible—. El respaldo a la inicial lo trae solo, y también
              cubre la foto que ya no está. */}
          <IconButton onClick={(e) => setMenu(e.currentTarget)} size="small" sx={{ ml: 0.5, flexShrink: 0 }}
            aria-label={t('ciber.nav.account')}>
            <UserAvatar
              name={user?.full_name} email={user?.email} avatarKey={user?.avatar_key} size={32}
              sx={{ bgcolor: (t) => alpha(t.palette.appBar.contrastText, 0.25), color: 'appBar.contrastText' }}
            />
          </IconButton>
        </Toolbar>

        {/* La segunda fila, sólo en el teléfono. Scrollea de costado en vez de
            apilarse: la barra tiene que seguir midiendo lo mismo cuando aparezca
            un destino más. */}
        <Box sx={{
          display: { xs: 'flex', sm: 'none' },
          gap: 0.5,
          px: 1,
          pb: 0.5,
          overflowX: 'auto',
          // Sin barra de scroll: en un teléfono se arrastra con el dedo, y la
          // barra le comería alto a una fila que ya es baja.
          scrollbarWidth: 'none',
          '&::-webkit-scrollbar': { display: 'none' }
        }}>
          {destinos}
        </Box>
      </AppBar>

      <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        <Box sx={{ px: 2, py: 1, maxWidth: 260 }}>
          <Typography variant="body2" fontWeight={500} noWrap>{user?.full_name}</Typography>
          <Typography variant="caption" color="text.secondary" noWrap display="block">{user?.email}</Typography>
        </Box>
        <Divider />

        {/* `/ciber/perfil` y no `/profile`: es la MISMA pantalla, pero aquella
            vive adentro del panel y a un cliente lo rebota `SoloAdministracion`. */}
        <MenuItem onClick={() => { setMenu(null); navigate('/ciber/perfil') }}>
          <ListItemIcon><PersonIcon fontSize="small" /></ListItemIcon>
          {t('ciber.nav.account')}
        </MenuItem>

        {/* Sólo para quien administra: para un cliente el panel no existe. */}
        {hasPermission('vms.read.all') && (
          <MenuItem onClick={() => { setMenu(null); navigate('/panel') }}>
            <ListItemIcon><DashboardIcon fontSize="small" /></ListItemIcon>
            {t('ciber.nav.toPanel')}
          </MenuItem>
        )}

        <Divider />
        <MenuItem onClick={() => { setMenu(null); cerrarSesion() }}>
          <ListItemIcon><LogoutIcon fontSize="small" /></ListItemIcon>
          {t('ciber.nav.logout')}
        </MenuItem>
      </Menu>

      {/* Espaciador. Es un `<Toolbar/>` más la segunda fila cuando existe: sin
          contarla, el contenido arranca tapado por los destinos en el teléfono. */}
      <Toolbar sx={{ minHeight: { xs: 56 } }} />
      <Box sx={{ display: { xs: 'block', sm: 'none' }, height: 40 }} />
    </>
  )
}
