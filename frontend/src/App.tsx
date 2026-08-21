import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { Box, CircularProgress } from '@mui/material'
import { AppShell } from './layout/AppShell'
import { AuthGuard, PermissionGuard } from './auth/AuthGuard'
import { Navigate } from 'react-router-dom'
import { useAuthStore } from './auth/store'
import { DashboardPage } from './features/dashboard/DashboardPage'

/**
 * Lo que NO baja al entrar.
 *
 * El panel era un solo archivo de 1,2 MB: quien abría el inicio se descargaba
 * la grilla de datos, la consola con su teclado en pantalla y las seis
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
const VmListPage = lazy(() => import('./features/vms/VmListPage').then((m) => ({ default: m.VmListPage })))
const VmDetailPage = lazy(() => import('./features/vms/VmDetailPage').then((m) => ({ default: m.VmDetailPage })))
const VmWizardPage = lazy(() => import('./features/vms/VmWizardPage').then((m) => ({ default: m.VmWizardPage })))
const CiberPage = lazy(() => import('./features/ciber/CiberPage').then((m) => ({ default: m.CiberPage })))
const ConsolePage = lazy(() => import('./features/console/ConsolePage').then((m) => ({ default: m.ConsolePage })))
const ProfilePage = lazy(() => import('./features/profile/ProfilePage').then((m) => ({ default: m.ProfilePage })))
const UsersPage = lazy(() => import('./features/admin/users/UsersPage').then((m) => ({ default: m.UsersPage })))
const TemplatesPage = lazy(() => import('./features/admin/templates/TemplatesPage').then((m) => ({ default: m.TemplatesPage })))
const AuditPage = lazy(() => import('./features/admin/audit/AuditPage').then((m) => ({ default: m.AuditPage })))
const PlansPage = lazy(() => import('./features/admin/plans/PlansPage').then((m) => ({ default: m.PlansPage })))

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
          {/* La cara del cliente del ciber, TAMBIÉN fuera del AppShell y por el
              mismo motivo que la consola: no tiene barra lateral, ni buscador,
              ni menú de administración. Es una pantalla y un botón. Meterla
              adentro del panel la rodearía de todo lo que el cliente no tiene
              por qué ver — y de vocabulario que no entiende. */}
          <Route path="/ciber" element={<AuthGuard><CiberPage /></AuthGuard>} />
          {/* TODO el panel queda detrás de un permiso de administración.
              No es cosmética: el cliente del ciber ya no tiene permisos sobre
              VMs (ver `USER_PERMISSIONS` en el backend), así que estas pantallas
              se le romperían de a una — listados vacíos, botones que dan 403 —
              en vez de decirle que no es su lugar. `PermissionGuard` lo manda a
              `/`, que para él redirige a `/ciber`.

              `vms.read.all` como llave y no el nombre del rol: es el permiso que
              sólo tiene quien administra, y preguntar por el permiso hace que un
              rol nuevo funcione sin tocar esta línea. */}
          <Route element={<AuthGuard><SoloAdministracion><AppShell /></SoloAdministracion></AuthGuard>}>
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
            {/* `payments.create` y no `credits.read.own`: la pantalla es para
                cargar saldo, y quien solo puede MIRAR el suyo no tiene nada que
                hacer ahí. El canje de códigos vive en la misma pantalla porque
                es el otro camino por el que entra saldo. */}
            <Route path="admin/users" element={<PermissionGuard perm="users.read"><UsersPage /></PermissionGuard>} />
            <Route path="admin/plans" element={<PermissionGuard perm="plans.manage"><PlansPage /></PermissionGuard>} />
            {/* `templates.write`, no `.read`: el permiso de lectura lo tiene todo
                usuario para poder elegir el SO al crear una VM. Con `.read` acá, la
                ruta quedaba abierta escribiéndola a mano en la URL. */}
            <Route path="admin/templates" element={<PermissionGuard perm="templates.write"><TemplatesPage /></PermissionGuard>} />
            <Route path="admin/audit" element={<PermissionGuard perm="audit.read"><AuditPage /></PermissionGuard>} />
            {/* Los dos, con `billing.manage` y `settings.manage`: son
                exclusivos del superadmin. Crear un código promocional ES
                acreditar saldo, solo que diferido y en lote. */}
            <Route path="admin/settings" element={<PermissionGuard perm="settings.manage"><SettingsPage /></PermissionGuard>} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}

/**
 * Deja pasar sólo a quien administra; al resto lo manda al ciber.
 *
 * Aparte de `PermissionGuard` aunque se le parezca: aquel redirige a `/`, y si
 * se usara acá mandaría al cliente de vuelta a la misma puerta que le acaba de
 * cerrar — un rebote infinito entre `/` y `/`. Éste manda a donde el cliente sí
 * tiene algo que hacer.
 */
function SoloAdministracion ({ children }: { children: React.ReactNode }) {
  const hasPermission = useAuthStore((s) => s.hasPermission)
  if (!hasPermission('vms.read.all')) return <Navigate to="/ciber" replace />
  return <>{children}</>
}
