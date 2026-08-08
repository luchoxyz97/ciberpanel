import { useState, type ReactNode } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  AppBar, Box, Drawer, IconButton, List, ListItemButton, ListItemIcon, ListItemText,
  Toolbar, Typography, useMediaQuery, useTheme, Avatar, Menu, MenuItem, Divider, Tooltip
} from '@mui/material'
import MenuIcon from '@mui/icons-material/Menu'
import DashboardIcon from '@mui/icons-material/DashboardOutlined'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import PeopleIcon from '@mui/icons-material/PeopleOutline'
import LayersIcon from '@mui/icons-material/LayersOutlined'
import PublicIcon from '@mui/icons-material/PublicOutlined'
import HistoryIcon from '@mui/icons-material/HistoryOutlined'
import HubIcon from '@mui/icons-material/HubOutlined'
import VpnKeyIcon from '@mui/icons-material/VpnKeyOutlined'
import PaymentsIcon from '@mui/icons-material/PaymentsOutlined'
import AccountCircleIcon from '@mui/icons-material/AccountCircleOutlined'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import { useAuthStore } from '../auth/store'
import { authApi } from '../api/endpoints'
import { ProvisioningDialog } from '../features/vms/ProvisioningDialog'
import { useForgetCredentialsOnLeave } from '../features/vms/provisioningStore'
import { GlobalSearch } from '../features/search/GlobalSearch'
import { usePanelName } from '../app/usePanelName'
import { resetAppQueries } from '../app/queryClient'
import { CreditsBadge } from '../features/billing/CreditsBadge'

const DRAWER_WIDTH = 260
const DRAWER_MINI = 72
const COLLAPSE_KEY = 'vpscp_nav_collapsed'

interface NavItem {
  label: string
  icon: ReactNode
  path: string
  perm?: string
}

interface NavSection {
  title: string
  items: NavItem[]
}

const NAV_SECTIONS: NavSection[] = [
  {
    title: 'Recursos',
    items: [
      { label: 'Panel', icon: <DashboardIcon />, path: '/' },
      { label: 'Máquinas virtuales', icon: <DnsIcon />, path: '/vms' },
      // En «Recursos» y no en «Administración»: una VPN la arma el propio
      // usuario para llegar a sus VMs, igual que abre un puerto. No es
      // infraestructura del host.
      { label: 'VPN', icon: <VpnKeyIcon />, path: '/vpn', perm: 'vpn.read.own' }
    ]
  },
  {
    title: 'Administración',
    items: [
      { label: 'Usuarios', icon: <PeopleIcon />, path: '/admin/users', perm: 'users.read' },
      { label: 'Planes y precios', icon: <PaymentsIcon />, path: '/admin/plans', perm: 'plans.manage' },
      // `templates.write` y no `templates.read`: el permiso de lectura lo tiene
      // TODO usuario porque lo necesita para elegir el sistema operativo al
      // crear una VM. Gatear el menú con él dejaba el catálogo de administración
      // a la vista de cualquiera.
      { label: 'Plantillas', icon: <LayersIcon />, path: '/admin/templates', perm: 'templates.write' },
      { label: 'Pool de IPs', icon: <PublicIcon />, path: '/admin/ip-pool', perm: 'ippool.read' },
      { label: 'Bridges de red', icon: <HubIcon />, path: '/admin/network', perm: 'network.bridges.read' },
      { label: 'Auditoría', icon: <HistoryIcon />, path: '/admin/audit', perm: 'audit.read' }
    ]
  }
]

export function AppShell () {
  const theme = useTheme()
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'))
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1')
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const { user, hasPermission, refreshToken, clear } = useAuthStore()
  // El nombre sale de la base (lo configura el superadmin), no de una constante.
  const panelName = usePanelName()

  // Las credenciales del alta se muestran una sola vez: se descartan en cuanto
  // el usuario deja la página de esa VM.
  useForgetCredentialsOnLeave()

  // El mini-drawer es solo de escritorio: en mobile el cajón es temporal y se
  // abre entero, que es donde tiene sentido.
  const mini = isDesktop && collapsed
  const navWidth = mini ? DRAWER_MINI : DRAWER_WIDTH

  function toggleCollapsed () {
    setCollapsed((c) => {
      localStorage.setItem(COLLAPSE_KEY, c ? '0' : '1')
      return !c
    })
  }

  const isActive = (path: string) =>
    path === '/' ? location.pathname === '/' : location.pathname.startsWith(path)

  const drawerContent = (
    <Box sx={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <Box sx={{ flexGrow: 1, overflowY: 'auto', overflowX: 'hidden', pt: 1 }}>
        {NAV_SECTIONS.map((section) => {
          const items = section.items.filter((item) => !item.perm || hasPermission(item.perm))
          // Una sección sin nada visible no deja un título huérfano.
          if (!items.length) return null
          return (
            <Box key={section.title} sx={{ mb: 1 }}>
              {!mini && (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ px: 3, py: 1, display: 'block', fontWeight: 500 }}
                >
                  {section.title}
                </Typography>
              )}
              {mini && <Divider sx={{ my: 1 }} />}
              <List disablePadding>
                {items.map((item) => (
                  <Tooltip key={item.path} title={mini ? item.label : ''} placement="right">
                    <ListItemButton
                      selected={isActive(item.path)}
                      onClick={() => { navigate(item.path); setMobileOpen(false) }}
                      sx={{
                        height: 40,
                        justifyContent: mini ? 'center' : 'flex-start',
                        px: mini ? 0 : 3,
                        // La píldora azul de la consola: redondeada solo a la
                        // derecha, pegada al borde izquierdo del cajón.
                        borderTopRightRadius: 20,
                        borderBottomRightRadius: 20,
                        mr: mini ? 0 : 1,
                        '&.Mui-selected': {
                          bgcolor: 'rgba(26,115,232,.12)',
                          color: 'primary.main',
                          '& .MuiListItemIcon-root': { color: 'primary.main' },
                          '&:hover': { bgcolor: 'rgba(26,115,232,.18)' }
                        }
                      }}
                    >
                      <ListItemIcon sx={{ minWidth: mini ? 'auto' : 40, color: 'text.secondary' }}>
                        {item.icon}
                      </ListItemIcon>
                      {!mini && (
                        <ListItemText primary={item.label} slotProps={{ primary: { fontSize: 14 } }} />
                      )}
                    </ListItemButton>
                  </Tooltip>
                ))}
              </List>
            </Box>
          )
        })}
      </Box>

      {isDesktop && (
        <>
          <Divider />
          <Box sx={{ display: 'flex', justifyContent: mini ? 'center' : 'flex-start', px: mini ? 0 : 2, py: 0.5 }}>
            <Tooltip title={mini ? 'Expandir menú' : 'Contraer menú'} placement="right">
              <IconButton size="small" onClick={toggleCollapsed} aria-label="contraer menú">
                {mini ? <ChevronRightIcon /> : <ChevronLeftIcon />}
              </IconButton>
            </Tooltip>
          </Box>
        </>
      )}
    </Box>
  )

  async function handleLogout () {
    if (refreshToken) await authApi.logout(refreshToken).catch(() => {})
    clear()
    // Los tokens se van del `sessionStorage`, pero las VMs, el saldo y los
    // usuarios siguen en la caché de react-query: sin esto, quien ingrese con
    // otra cuenta en esta misma pestaña los ve por un instante.
    resetAppQueries()
    navigate('/login')
  }

  const drawerPaperSx = {
    width: navWidth,
    boxSizing: 'border-box' as const,
    borderRight: `1px solid ${theme.palette.divider}`,
    // El cajón arranca DEBAJO de la barra, que ocupa el ancho completo. Es la
    // relación inversa a la que tenía el panel antes, y es lo que hace que se
    // vea como la consola de Google Cloud.
    top: 64,
    height: 'calc(100% - 64px)',
    transition: theme.transitions.create('width', { duration: theme.transitions.duration.shorter })
  }

  return (
    <Box sx={{ display: 'flex', minHeight: '100vh' }}>
      <AppBar
        position="fixed"
        color="primary"
        sx={{ zIndex: theme.zIndex.drawer + 1 }}
      >
        <Toolbar sx={{ gap: 1 }}>
          <IconButton
            edge="start"
            color="inherit"
            onClick={() => (isDesktop ? toggleCollapsed() : setMobileOpen(true))}
            aria-label="menú"
          >
            <MenuIcon />
          </IconButton>
          <Typography
            variant="h6"
            noWrap
            sx={{ fontWeight: 400, mr: 1, display: { xs: 'none', sm: 'block' } }}
          >
            {panelName}
          </Typography>

          {/* Se estira solo: no lleva espaciador al lado porque el que tiene que
              ocupar el ancho sobrante es el buscador, no el hueco. */}
          <GlobalSearch />

          <CreditsBadge />

          <IconButton edge="end" onClick={(e) => setAnchorEl(e.currentTarget)} aria-label="cuenta">
            <Avatar sx={{ width: 32, height: 32, bgcolor: 'rgba(255,255,255,.25)', fontSize: 14, color: '#fff' }}>
              {(user?.full_name || user?.email || '?').slice(0, 1).toUpperCase()}
            </Avatar>
          </IconButton>
          <Menu anchorEl={anchorEl} open={Boolean(anchorEl)} onClose={() => setAnchorEl(null)}>
            <MenuItem disabled sx={{ opacity: '1 !important' }}>
              <Box>
                <Typography variant="body2" fontWeight={600}>{user?.full_name}</Typography>
                <Typography variant="caption" color="text.secondary">{user?.role?.name}</Typography>
              </Box>
            </MenuItem>
            <Divider />
            <MenuItem onClick={() => { setAnchorEl(null); navigate('/profile') }}>
              <AccountCircleIcon fontSize="small" sx={{ mr: 1 }} /> Perfil
            </MenuItem>
            <MenuItem onClick={handleLogout}>Cerrar sesión</MenuItem>
          </Menu>
        </Toolbar>
      </AppBar>

      <Box component="nav" sx={{ width: { md: navWidth }, flexShrink: { md: 0 } }}>
        {isDesktop ? (
          <Drawer variant="permanent" open sx={{ '& .MuiDrawer-paper': drawerPaperSx }}>
            {drawerContent}
          </Drawer>
        ) : (
          <Drawer
            variant="temporary"
            open={mobileOpen}
            onClose={() => setMobileOpen(false)}
            ModalProps={{ keepMounted: true }}
            sx={{
              // Por encima de la barra, no por debajo: la barra tiene
              // `zIndex: drawer + 1` para que el cajón permanente de escritorio
              // arranque debajo de ella, pero en mobile el cajón es un overlay
              // y con ese mismo z-index la barra le taparía el primer ítem.
              zIndex: theme.zIndex.drawer + 2,
              '& .MuiDrawer-paper': { width: DRAWER_WIDTH, boxSizing: 'border-box', pt: 1 }
            }}
          >
            {drawerContent}
          </Drawer>
        )}
      </Box>

      <Box
        component="main"
        sx={{
          flexGrow: 1,
          width: { md: `calc(100% - ${navWidth}px)` },
          minWidth: 0
        }}
      >
        <Toolbar />
        <Box sx={{ p: { xs: 2, sm: 3 } }}>
          <Outlet />
        </Box>
      </Box>

      {/* Va acá y no en el asistente: el alta navega de /vms/nueva a /vms/:id
          apenas el backend devuelve el id, y montado en cualquiera de esas dos
          páginas el diálogo se desmontaría justo en ese salto. */}
      <ProvisioningDialog />
    </Box>
  )
}
