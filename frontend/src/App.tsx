import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { Box, CircularProgress } from '@mui/material'
import { AppShell } from './layout/AppShell'
import { AuthGuard, PermissionGuard } from './auth/AuthGuard'
import { DashboardPage } from './features/dashboard/DashboardPage'

/**
 * Lo que NO baja al entrar.
 *
 * El panel era un solo archivo de 1,2 MB: quien abría el inicio se descargaba
 * la grilla de datos, la consola VNC con su teclado en pantalla y las seis
 * pantallas de administración que un usuario común no puede ni abrir. Todo eso
 * ahora llega cuando se necesita.
 *
 * El corte no es arbitrario, sigue lo que pesa y lo que se usa poco:
 *
 * - **La grilla** (`@mui/x-data-grid`) son ~95 KB comprimidos y solo la usan
 *   estas cuatro pantallas. El inicio no la toca.
 * - **La consola** se abre en una ventana aparte y arrastra el teclado en
 *   pantalla y el CSS de xterm; hasta ahora la pagaba todo el mundo.
 * - **Administración** es de un puñado de personas.
 *
 * Dos condiciones que hubo que arreglar antes, porque sin ellas `lazy` no
 * separa nada: `openConsoleWindow` vivía dentro del detalle de la VM (así que
 * el listado lo arrastraba entero) y `describeRunway` dentro del panel de
 * inicio (así que la barra superior, que está en todas las pantallas, lo
 * arrastraba entero). Los dos se mudaron a módulos propios. Si alguien vuelve a
 * exportar un helper desde una página, esto deja de servir en silencio.
 */
// El login se difiere aunque sea la primera pantalla de quien no tiene sesión:
// arrastra `zod` + `react-hook-form` (~25 KB comprimidos) para validar dos
// campos, y la mayoría de las cargas del panel son de alguien que YA entró y
// nunca lo va a renderizar. Quien sí inicia sesión paga una ida y vuelta más.
const LoginPage = lazy(() => import('./features/auth/LoginPage').then((m) => ({ default: m.LoginPage })))
const SuspendedPage = lazy(() => import('./features/auth/SuspendedPage').then((m) => ({ default: m.SuspendedPage })))
const VmListPage = lazy(() => import('./features/vms/VmListPage').then((m) => ({ default: m.VmListPage })))
const VmDetailPage = lazy(() => import('./features/vms/VmDetailPage').then((m) => ({ default: m.VmDetailPage })))
const VmWizardPage = lazy(() => import('./features/vms/VmWizardPage').then((m) => ({ default: m.VmWizardPage })))
const ConsolePage = lazy(() => import('./features/console/ConsolePage').then((m) => ({ default: m.ConsolePage })))
const ProfilePage = lazy(() => import('./features/profile/ProfilePage').then((m) => ({ default: m.ProfilePage })))
const VpnPage = lazy(() => import('./features/vpn/VpnPage').then((m) => ({ default: m.VpnPage })))
const VpnNetworkPage = lazy(() => import('./features/vpn/VpnNetworkPage').then((m) => ({ default: m.VpnNetworkPage })))
const UsersPage = lazy(() => import('./features/admin/users/UsersPage').then((m) => ({ default: m.UsersPage })))
const TemplatesPage = lazy(() => import('./features/admin/templates/TemplatesPage').then((m) => ({ default: m.TemplatesPage })))
const IpPoolPage = lazy(() => import('./features/admin/ippool/IpPoolPage').then((m) => ({ default: m.IpPoolPage })))
const AuditPage = lazy(() => import('./features/admin/audit/AuditPage').then((m) => ({ default: m.AuditPage })))
const PlansPage = lazy(() => import('./features/admin/plans/PlansPage').then((m) => ({ default: m.PlansPage })))
const BridgesPage = lazy(() => import('./features/admin/bridges/BridgesPage').then((m) => ({ default: m.BridgesPage })))

/** Mientras baja el trozo de la pantalla. Es el mismo spinner del `AuthGuard`. */
function Cargando () {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '60vh' }}>
      <CircularProgress />
    </Box>
  )
}

export function App () {
  return (
    <BrowserRouter>
      <Suspense fallback={<Cargando />}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          {/* Sin `AuthGuard`: quien llega acá ya no tiene token, y el guard lo
              mandaría al login. Ver el comentario de `SuspendedPage`. */}
          <Route path="/suspended" element={<SuspendedPage />} />
          {/* La consola vive fuera del AppShell: se abre en una ventana aparte
              (window.open desde el detalle de la VM) y necesita toda la pantalla,
              sin barra lateral ni encabezado del panel. */}
          <Route path="/console/:id" element={<AuthGuard><ConsolePage /></AuthGuard>} />
          <Route element={<AuthGuard><AppShell /></AuthGuard>}>
            <Route index element={<DashboardPage />} />
            <Route path="vms" element={<VmListPage />} />
            <Route path="vms/new" element={<VmWizardPage />} />
            <Route path="vms/:id" element={<VmDetailPage />} />
            <Route path="profile" element={<ProfilePage />} />
            {/* `vpn.read.own` y no `.all`: la pantalla lista lo propio de quien
                entra, y el backend acota la consulta por dueño. Un admin con
                `.all` tiene el permiso igual por herencia del rol Usuario. */}
            <Route path="vpn" element={<PermissionGuard perm="vpn.read.own"><VpnPage /></PermissionGuard>} />
            <Route path="vpn/:id" element={<PermissionGuard perm="vpn.read.own"><VpnNetworkPage /></PermissionGuard>} />
            <Route path="admin/users" element={<PermissionGuard perm="users.read"><UsersPage /></PermissionGuard>} />
            <Route path="admin/plans" element={<PermissionGuard perm="plans.manage"><PlansPage /></PermissionGuard>} />
            {/* `templates.write`, no `.read`: el permiso de lectura lo tiene todo
                usuario para poder elegir el SO al crear una VM. Con `.read` acá, la
                ruta quedaba abierta escribiéndola a mano en la URL. */}
            <Route path="admin/templates" element={<PermissionGuard perm="templates.write"><TemplatesPage /></PermissionGuard>} />
            <Route path="admin/ip-pool" element={<PermissionGuard perm="ippool.read"><IpPoolPage /></PermissionGuard>} />
            <Route path="admin/audit" element={<PermissionGuard perm="audit.read"><AuditPage /></PermissionGuard>} />
            <Route path="admin/network" element={<PermissionGuard perm="network.bridges.read"><BridgesPage /></PermissionGuard>} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
