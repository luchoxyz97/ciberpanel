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
const RegisterPage = lazy(() => import('./features/auth/RegisterPage').then((m) => ({ default: m.RegisterPage })))
const VerifyPendingPage = lazy(() => import('./features/auth/VerifyPendingPage').then((m) => ({ default: m.VerifyPendingPage })))
const VerifyEmailPage = lazy(() => import('./features/auth/VerifyEmailPage').then((m) => ({ default: m.VerifyEmailPage })))
const ForgotPasswordPage = lazy(() => import('./features/auth/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage })))
const ResetPasswordPage = lazy(() => import('./features/auth/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage })))
const SupportListPage = lazy(() => import('./features/support/SupportListPage').then((m) => ({ default: m.SupportListPage })))
const SupportTicketPage = lazy(() => import('./features/support/SupportTicketPage').then((m) => ({ default: m.SupportTicketPage })))
const SettingsPage = lazy(() => import('./features/admin/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })))
const PromoCodesPage = lazy(() => import('./features/admin/promos/PromoCodesPage').then((m) => ({ default: m.PromoCodesPage })))
const VmListPage = lazy(() => import('./features/vms/VmListPage').then((m) => ({ default: m.VmListPage })))
const VmDetailPage = lazy(() => import('./features/vms/VmDetailPage').then((m) => ({ default: m.VmDetailPage })))
const VmWizardPage = lazy(() => import('./features/vms/VmWizardPage').then((m) => ({ default: m.VmWizardPage })))
const ConsolePage = lazy(() => import('./features/console/ConsolePage').then((m) => ({ default: m.ConsolePage })))
const ProfilePage = lazy(() => import('./features/profile/ProfilePage').then((m) => ({ default: m.ProfilePage })))
const VpnPage = lazy(() => import('./features/vpn/VpnPage').then((m) => ({ default: m.VpnPage })))
const TopUpPage = lazy(() => import('./features/billing/TopUpPage').then((m) => ({ default: m.TopUpPage })))
const PaymentResultPage = lazy(() => import('./features/billing/PaymentResultPage').then((m) => ({ default: m.PaymentResultPage })))
const QuoteListPage = lazy(() => import('./features/quotes/QuoteListPage').then((m) => ({ default: m.QuoteListPage })))
const QuoteBuilderPage = lazy(() => import('./features/quotes/QuoteBuilderPage').then((m) => ({ default: m.QuoteBuilderPage })))
const QuoteDetailPage = lazy(() => import('./features/quotes/QuoteDetailPage').then((m) => ({ default: m.QuoteDetailPage })))
const VpnNetworkPage = lazy(() => import('./features/vpn/VpnNetworkPage').then((m) => ({ default: m.VpnNetworkPage })))
const VpcPage = lazy(() => import('./features/vpc/VpcPage').then((m) => ({ default: m.VpcPage })))
const VpcNetworkPage = lazy(() => import('./features/vpc/VpcNetworkPage').then((m) => ({ default: m.VpcNetworkPage })))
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
          {/* Las cinco del alta y la recuperación. Todas públicas por
              definición: se usan cuando no hay sesión, o justo antes de que la
              haya. Las dos que reciben un token lo leen del query string, que es
              lo que trae el enlace del correo. */}
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/verify-pending" element={<VerifyPendingPage />} />
          <Route path="/verify" element={<VerifyEmailPage />} />
          <Route path="/forgot" element={<ForgotPasswordPage />} />
          <Route path="/reset" element={<ResetPasswordPage />} />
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
            {/* `support.read.own` lo tiene todo usuario: abrir un ticket es lo
                mínimo que tiene que poder hacer cualquiera. La bandeja completa
                la habilita el backend con `support.read.all`, en la misma
                pantalla. */}
            <Route path="soporte" element={<PermissionGuard perm="support.read.own"><SupportListPage /></PermissionGuard>} />
            <Route path="soporte/:id" element={<PermissionGuard perm="support.read.own"><SupportTicketPage /></PermissionGuard>} />
            {/* `vpn.read.own` y no `.all`: la pantalla lista lo propio de quien
                entra, y el backend acota la consulta por dueño. Un admin con
                `.all` tiene el permiso igual por herencia del rol Usuario. */}
            <Route path="vpn" element={<PermissionGuard perm="vpn.read.own"><VpnPage /></PermissionGuard>} />
            <Route path="vpn/:id" element={<PermissionGuard perm="vpn.read.own"><VpnNetworkPage /></PermissionGuard>} />
            {/* `vpc.read.own` y no `.all`, mismo criterio que la VPN: la pantalla
                lista lo propio de quien entra. */}
            <Route path="redes-internas" element={<PermissionGuard perm="vpc.read.own"><VpcPage /></PermissionGuard>} />
            <Route path="redes-internas/:id" element={<PermissionGuard perm="vpc.read.own"><VpcNetworkPage /></PermissionGuard>} />
            {/* En castellano como `/soporte`. `quotes.read.own` y no `.all`:
                la pantalla lista lo propio de quien entra y el backend acota la
                consulta por dueño; un admin tiene el permiso igual por herencia.
                El armador pide `quotes.create`, que es lo que de verdad hace. */}
            <Route path="presupuestos" element={<PermissionGuard perm="quotes.read.own"><QuoteListPage /></PermissionGuard>} />
            <Route path="presupuestos/nuevo" element={<PermissionGuard perm="quotes.create"><QuoteBuilderPage /></PermissionGuard>} />
            <Route path="presupuestos/:id" element={<PermissionGuard perm="quotes.read.own"><QuoteDetailPage /></PermissionGuard>} />
            {/* `payments.create` y no `credits.read.own`: la pantalla es para
                cargar saldo, y quien solo puede MIRAR el suyo no tiene nada que
                hacer ahí. El canje de códigos vive en la misma pantalla porque
                es el otro camino por el que entra saldo. */}
            <Route path="creditos" element={<PermissionGuard perm="payments.create"><TopUpPage /></PermissionGuard>} />
            <Route path="creditos/resultado" element={<PermissionGuard perm="payments.create"><PaymentResultPage /></PermissionGuard>} />
            <Route path="admin/users" element={<PermissionGuard perm="users.read"><UsersPage /></PermissionGuard>} />
            <Route path="admin/plans" element={<PermissionGuard perm="plans.manage"><PlansPage /></PermissionGuard>} />
            {/* `templates.write`, no `.read`: el permiso de lectura lo tiene todo
                usuario para poder elegir el SO al crear una VM. Con `.read` acá, la
                ruta quedaba abierta escribiéndola a mano en la URL. */}
            <Route path="admin/templates" element={<PermissionGuard perm="templates.write"><TemplatesPage /></PermissionGuard>} />
            <Route path="admin/ip-pool" element={<PermissionGuard perm="ippool.read"><IpPoolPage /></PermissionGuard>} />
            <Route path="admin/audit" element={<PermissionGuard perm="audit.read"><AuditPage /></PermissionGuard>} />
            <Route path="admin/network" element={<PermissionGuard perm="network.bridges.read"><BridgesPage /></PermissionGuard>} />
            {/* Los dos, con `billing.manage` y `settings.manage`: son
                exclusivos del superadmin. Crear un código promocional ES
                acreditar saldo, solo que diferido y en lote. */}
            <Route path="admin/promos" element={<PermissionGuard perm="billing.manage"><PromoCodesPage /></PermissionGuard>} />
            <Route path="admin/settings" element={<PermissionGuard perm="settings.manage"><SettingsPage /></PermissionGuard>} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}
