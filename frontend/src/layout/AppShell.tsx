import { useState, type ReactNode } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  AppBar, Box, Drawer, IconButton, List, ListItemButton, ListItemIcon, ListItemText,
  Toolbar, Typography, useMediaQuery, useTheme, Menu, MenuItem, Divider, Tooltip, alpha
} from '@mui/material'
import MenuIcon from '@mui/icons-material/Menu'
import DashboardIcon from '@mui/icons-material/DashboardOutlined'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import PeopleIcon from '@mui/icons-material/PeopleOutline'
import LayersIcon from '@mui/icons-material/LayersOutlined'
import PublicIcon from '@mui/icons-material/PublicOutlined'
import HistoryIcon from '@mui/icons-material/HistoryOutlined'
import HubIcon from '@mui/icons-material/HubOutlined'
import ReceiptLongIcon from '@mui/icons-material/ReceiptLongOutlined'
import AddCardIcon from '@mui/icons-material/AddCardOutlined'
import VpnKeyIcon from '@mui/icons-material/VpnKeyOutlined'
import LanIcon from '@mui/icons-material/LanOutlined'
import PaymentsIcon from '@mui/icons-material/PaymentsOutlined'
import SupportIcon from '@mui/icons-material/SupportAgentOutlined'
import RedeemIcon from '@mui/icons-material/RedeemOutlined'
import SettingsIcon from '@mui/icons-material/SettingsOutlined'
import MenuBookIcon from '@mui/icons-material/MenuBookOutlined'
import AccountCircleIcon from '@mui/icons-material/AccountCircleOutlined'
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft'
import ChevronRightIcon from '@mui/icons-material/ChevronRight'
import { useAuthStore } from '../auth/store'
import { authApi } from '../api/endpoints'
import { ProvisioningDialog } from '../features/vms/ProvisioningDialog'
import { useForgetCredentialsOnLeave } from '../features/vms/provisioningStore'
import { GlobalSearch } from '../features/search/GlobalSearch'
import { PanelBrand } from '../shared/PanelBrand'
import { ErrorBoundary } from '../app/ErrorBoundary'
import { resetAppQueries } from '../app/queryClient'
import { CreditsBadge } from '../features/billing/CreditsBadge'
import { UserAvatar } from '../shared/UserAvatar'
import { useT } from '../i18n/t'
import { useOperationMode } from '../shared/useOperationMode'

const DRAWER_WIDTH = 260
const DRAWER_MINI = 72
const COLLAPSE_KEY = 'vpscp_nav_collapsed'

interface NavItem {
  label: string
  icon: ReactNode
  path: string
  perm?: string
  /**
   * Abre en una pestaña nueva en vez de navegar por el router.
   *
   * El manual es un HTML estático servido por nginx, no una ruta de la SPA:
   * `navigate('/manual.html')` lo interceptaría React Router y nunca haría una
   * navegación real, así que la página no cargaría nunca.
   */
  external?: boolean
  /**
   * Se esconde cuando el panel corre sobre una red privada.
   *
   * No es lo mismo que un permiso. El permiso dice «vos no podés»; esto dice
   * «acá no existe»: en modo laboratorio no hay ningún pool de direcciones
   * públicas que administrar, y dejar el ítem en el menú prometería una pantalla
   * cuyo único contenido sería explicar por qué está vacía.
   */
  soloProveedor?: boolean
}

interface NavSection {
  title: string
  items: NavItem[]
}

/**
 * El menú. Los `label` son CLAVES del catálogo, no textos: se traducen al
 * pintar, dentro del componente. Con textos literales acá, el menú se quedaría
 * en el idioma que hubiera al importar el módulo.
 */
const NAV_SECTIONS: NavSection[] = [
  {
    title: 'common.nav.sectionResources',
    items: [
      { label: 'common.nav.dashboard', icon: <DashboardIcon />, path: '/' },
      { label: 'common.nav.vms', icon: <DnsIcon />, path: '/vms' },
      // En «Recursos» y no en «Administración»: una VPN la arma el propio
      // usuario para llegar a sus VMs, igual que abre un puerto. No es
      // infraestructura del host.
      { label: 'common.nav.vpn', icon: <VpnKeyIcon />, path: '/vpn', perm: 'vpn.read.own' },
      // Justo al lado de la VPN y por el mismo criterio, aunque resuelvan cosas
      // distintas: la VPN deja entrar a una persona desde afuera, la red interna
      // deja que dos máquinas del panel se hablen. Las dos las arma el usuario.
      { label: 'common.nav.vpc', icon: <LanIcon />, path: '/redes-internas', perm: 'vpc.read.own' },
      // Todo usuario tiene `support.read.own`: abrir un ticket es lo mínimo que
      // tiene que poder hacer cualquiera.
      // En «Recursos» y no en «Administración»: cotizar es algo que hace el
      // usuario para decidir qué contratar, igual que armar una VPN. Un solo
      // ítem y no dos: la misma pantalla le muestra al equipo los de todos.
      { label: 'common.nav.quotes', icon: <ReceiptLongIcon />, path: '/presupuestos', perm: 'quotes.read.own' },
      // En «Recursos» por el mismo criterio: cargar saldo es algo que hace el
      // usuario para sí mismo. Acreditarle saldo a OTRO sigue estando en
      // Administración, con `credits.manage`, que es un permiso distinto.
      { label: 'common.nav.credits', icon: <AddCardIcon />, path: '/creditos', perm: 'payments.create' },
      { label: 'common.nav.support', icon: <SupportIcon />, path: '/soporte', perm: 'support.read.own' }
    ]
  },
  {
    title: 'common.nav.sectionAdmin',
    items: [
      { label: 'common.nav.users', icon: <PeopleIcon />, path: '/admin/users', perm: 'users.read' },
      { label: 'common.nav.plans', icon: <PaymentsIcon />, path: '/admin/plans', perm: 'plans.manage' },
      { label: 'common.nav.promos', icon: <RedeemIcon />, path: '/admin/promos', perm: 'billing.manage' },
      // `templates.write` y no `templates.read`: el permiso de lectura lo tiene
      // TODO usuario porque lo necesita para elegir el sistema operativo al
      // crear una VM. Gatear el menú con él dejaba el catálogo de administración
      // a la vista de cualquiera.
      { label: 'common.nav.templates', icon: <LayersIcon />, path: '/admin/templates', perm: 'templates.write' },
      { label: 'common.nav.ipPool', icon: <PublicIcon />, path: '/admin/ip-pool', perm: 'ippool.read', soloProveedor: true },
      { label: 'common.nav.bridges', icon: <HubIcon />, path: '/admin/network', perm: 'network.bridges.read' },
      { label: 'common.nav.audit', icon: <HistoryIcon />, path: '/admin/audit', perm: 'audit.read' },
      { label: 'common.nav.settings', icon: <SettingsIcon />, path: '/admin/settings', perm: 'settings.manage' }
    ]
  },
  {
    // Sin permiso: el manual explica el panel entero y cada quien lee la parte
    // que le toca. Esconderlo a quien no administra sería esconderle cómo se usa
    // lo que sí puede hacer.
    title: 'common.nav.sectionHelp',
    items: [
      { label: 'common.nav.manual', icon: <MenuBookIcon />, path: '/manual.html', external: true }
    ]
  }
]

export function AppShell () {
  const t = useT()
  const theme = useTheme()
  const isDesktop = useMediaQuery(theme.breakpoints.up('md'))
  const [mobileOpen, setMobileOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1')
  const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null)
  const navigate = useNavigate()
  const location = useLocation()
  const { user, hasPermission, refreshToken, clear } = useAuthStore()
  // El menú es de las pocas cosas que ve TODO el mundo, así que la consulta del
  // modo se hace acá una vez y react-query la comparte con el resto del panel.
  const { esLaboratorio } = useOperationMode()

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
          const items = section.items.filter((item) =>
            (!item.perm || hasPermission(item.perm)) && !(item.soloProveedor && esLaboratorio))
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
                  {t(section.title)}
                </Typography>
              )}
              {mini && <Divider sx={{ my: 1 }} />}
              <List disablePadding>
                {items.map((item) => (
                  <Tooltip key={item.path} title={mini ? t(item.label) : ""} placement="right">
                    <ListItemButton
                      selected={!item.external && isActive(item.path)}
                      onClick={() => {
                        // `noopener` siempre: sin eso, la pestaña abierta puede
                        // tocar `window.opener` y renavegar el panel.
                        if (item.external) window.open(item.path, '_blank', 'noopener')
                        else navigate(item.path)
                        setMobileOpen(false)
                      }}
                      sx={{
                        height: 40,
                        justifyContent: mini ? 'center' : 'flex-start',
                        px: mini ? 0 : 3,
                        // La píldora azul de la consola: redondeada solo a la
                        // derecha, pegada al borde izquierdo del cajón.
                        borderTopRightRadius: 20,
                        borderBottomRightRadius: 20,
                        mr: mini ? 0 : 1,
                        // Tinte del color primario y no un azul escrito a mano:
                        // en un tema verde o violeta, aquel quedaba como una
                        // mancha celeste sin relación con nada.
                        '&.Mui-selected': {
                          bgcolor: alpha(theme.palette.primary.main, 0.12),
                          color: 'primary.main',
                          '& .MuiListItemIcon-root': { color: 'primary.main' },
                          '&:hover': { bgcolor: alpha(theme.palette.primary.main, 0.2) }
                        }
                      }}
                    >
                      <ListItemIcon sx={{ minWidth: mini ? 'auto' : 40, color: 'text.secondary' }}>
                        {item.icon}
                      </ListItemIcon>
                      {!mini && (
                        <ListItemText primary={t(item.label)} slotProps={{ primary: { fontSize: 14 } }} />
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
            <Tooltip title={mini ? t('console.expandMenu') : t('console.collapseMenu')} placement="right">
              <IconButton size="small" onClick={toggleCollapsed} aria-label={t('common.a11y.collapseMenu')}>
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
      {/* `appBar` y no `primary`: el contenido de la barra usa texto claro por
          `inherit`, y en los temas oscuros el `primary` es un color vivo sobre
          el que ese texto no se lee. El token vale lo mismo que `primary` en el
          tema claro, así que ahí no cambia nada. */}
      <AppBar
        position="fixed"
        color="appBar"
        sx={{ zIndex: theme.zIndex.drawer + 1 }}
      >
        <Toolbar sx={{ gap: 1 }}>
          <IconButton
            edge="start"
            color="inherit"
            onClick={() => (isDesktop ? toggleCollapsed() : setMobileOpen(true))}
            aria-label={t('common.a11y.menu')}
          >
            <MenuIcon />
          </IconButton>
          {/* El isotipo se ve SIEMPRE, incluido el teléfono; el nombre sigue
              ocultándose en `xs` para dejarle el ancho al buscador. Es
              exactamente para lo que sirve un isotipo. */}
          <PanelBrand ocultarNombreEnXs sx={{ mr: 1 }} />

          {/* Se estira solo: no lleva espaciador al lado porque el que tiene que
              ocupar el ancho sobrante es el buscador, no el hueco. */}
          <GlobalSearch />

          <CreditsBadge />

          <IconButton edge="end" onClick={(e) => setAnchorEl(e.currentTarget)} aria-label={t('common.a11y.account')}>
            <UserAvatar
              name={user?.full_name} email={user?.email} avatarKey={user?.avatar_key} size={32}
              // Derivado del token de la barra: se autocorrige para cualquier
              // paleta futura, en vez de asumir que el fondo es azul.
              sx={{ bgcolor: alpha(theme.palette.appBar.contrastText, 0.25), color: 'appBar.contrastText' }}
            />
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
              <AccountCircleIcon fontSize="small" sx={{ mr: 1 }} /> {t('common.account.profile')}
            </MenuItem>
            <MenuItem onClick={handleLogout}>{t('common.account.logout')}</MenuItem>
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
          {/* Acota el daño de un error de renderizado a la pantalla que falla:
              la barra, el menú y el resto del panel siguen usables, y hay un
              cartel con un botón en vez de una pantalla en blanco. `resetKey`
              limpia el error al navegar. */}
          <ErrorBoundary resetKey={location.pathname}>
            <Outlet />
          </ErrorBoundary>
        </Box>
      </Box>

      {/* Va acá y no en el asistente: el alta navega de /vms/nueva a /vms/:id
          apenas el backend devuelve el id, y montado en cualquiera de esas dos
          páginas el diálogo se desmontaría justo en ese salto. */}
      <ProvisioningDialog />
    </Box>
  )
}
