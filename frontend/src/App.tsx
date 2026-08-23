import { lazy, Suspense } from 'react'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import { Box, CircularProgress } from '@mui/material'
import { AppShell } from './layout/AppShell'
import { AuthGuard, PermissionGuard } from './auth/AuthGuard'
import { Navigate, Outlet } from 'react-router-dom'
import { useAuthStore } from './auth/store'
import { DashboardPage } from './features/dashboard/DashboardPage'
import { BarraDelCiber } from './features/ciber/BarraDelCiber'
import { FondoDelCiber } from './theme/ciber/FondoDelCiber'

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
// La puerta del negocio. Se difiere como el resto aunque sea la primera
// pantalla de quien llega sin conocer esto: arrastra su propia escenografia y
// quien ya es cliente entra por `/ciber` o por `/panel` y nunca la renderiza.
const LandingPage = lazy(() => import('./features/landing/LandingPage').then((m) => ({ default: m.LandingPage })))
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
// Las dos que salieron de Ajustes. Cada funcionalidad, su pantalla: aquella
// terminó siendo 511 líneas haciendo cuatro cosas sin relación entre sí.
const TiempoPage = lazy(() => import('./features/admin/tiempo/TiempoPage').then((m) => ({ default: m.TiempoPage })))
const CapacidadPage = lazy(() => import('./features/admin/capacidad/CapacidadPage').then((m) => ({ default: m.CapacidadPage })))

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
          {/* La direccion principal es la PAGINA DE VENTA, no el panel.

              Es la unica ruta que se puede abrir sin cuenta, y por eso tiene que
              ser la de la puerta: alguien que llega por un enlace o por una
              busqueda todavia no sabe que es esto, y mandarlo a un formulario de
              inicio de sesion es pedirle la contrasena de una cuenta que no
              tiene, de un producto que no le explicamos.

              El tablero de administracion se mudo a `/panel`. Lo miran cinco
              personas; la puerta la mira todo el que llega. */}
          <Route path="/" element={<LandingPage />} />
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
              por qué ver — y de vocabulario que no entiende.

              El soporte cuelga de acá y no de `/soporte`, que vive adentro del
              panel: son las MISMAS pantallas con otro marco. Un cliente que
              entra a `/soporte` rebota contra `SoloAdministracion` —no tiene
              `vms.read.all`— y termina de vuelta en `/ciber` sin haber podido
              abrir un ticket. Que es justo cuando más lo necesita: si no puede
              usar su máquina, el ticket es su único canal. */}
          <Route path="/ciber" element={<AuthGuard><MarcoDelCliente /></AuthGuard>}>
            <Route index element={<CiberPage />} />
            {/* `soloMios`: un administrador que entra por acá está de cliente,
                y la bandeja de todo el mundo no es lo que vino a ver. */}
            {/* El soporte y el perfil se estrechan solos: son formularios y
                conversaciones, y a 1180 px una línea de texto se vuelve
                incómoda de leer. */}
            <Route path="soporte" element={<Box sx={{ maxWidth: 900, mx: 'auto' }}><SupportListPage soloMios /></Box>} />
            <Route path="soporte/:id" element={<Box sx={{ maxWidth: 900, mx: 'auto' }}><SupportTicketPage soloMios /></Box>} />
            {/* La MISMA `ProfilePage` que usa el panel, con otro marco. Es lo
                que React deja hacer y lo que conviene: la cuenta es la cuenta,
                y mantener dos pantallas para editar el mismo nombre es
                mantener dos pantallas que se van a desincronizar.

                `conTema={false}`: acá el selector de tema no se muestra. Esta
                cara se pinta con `theme/ciber` —la ciudad, el vidrio, el neón—
                y no con los tokens del tema, así que las siete opciones no
                cambiaban nada de lo que se estaba mirando. */}
            <Route path="perfil" element={<Box sx={{ maxWidth: 900, mx: 'auto' }}><ProfilePage conTema={false} /></Box>} />
          </Route>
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
            {/* El tablero se mudo de `/` a `/panel` para dejarle la direccion
                principal a la pagina de venta. El RESTO de las rutas del panel
                no se movio: `/vms`, `/admin/*` y `/soporte` siguen donde
                estaban, porque cambiarlas seria invalidar los favoritos y los
                enlaces de todo el que ya usa esto, a cambio de nada. */}
            <Route path="panel" element={<DashboardPage />} />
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
            {/* `templates.write`, no `.read`: el permiso de lectura lo tiene todo
                usuario para poder elegir el SO al crear una VM. Con `.read` acá, la
                ruta quedaba abierta escribiéndola a mano en la URL. */}
            <Route path="admin/templates" element={<PermissionGuard perm="templates.write"><TemplatesPage /></PermissionGuard>} />
            <Route path="admin/audit" element={<PermissionGuard perm="audit.read"><AuditPage /></PermissionGuard>} />
            {/* El negocio y el hierro, cada uno en su pantalla. Estaban adentro
                de Ajustes, que es configuración del panel: cambiar el nombre del
                panel no se parece en nada a cambiar cuánto sale una hora. */}
            <Route path="admin/tiempo" element={<PermissionGuard perm="settings.manage"><TiempoPage /></PermissionGuard>} />
            <Route path="admin/capacidad" element={<PermissionGuard perm="settings.manage"><CapacidadPage /></PermissionGuard>} />
            {/* Con `settings.manage`: es exclusiva del superadmin. Acá se
                tocan los topes, los bloques de tiempo y los presupuestos —
                todo lo que mueve plata. */}
            <Route path="admin/settings" element={<PermissionGuard perm="settings.manage"><SettingsPage /></PermissionGuard>} />
          </Route>
        </Routes>
      </Suspense>
    </BrowserRouter>
  )
}

/**
 * El marco de la cara del cliente: la barra de arriba, y nada más.
 *
 * ------------------------------------------------------------------------
 * NO HAY TABLERO, Y ES LA DECISIÓN
 * ------------------------------------------------------------------------
 *
 * El panel tiene `AppShell`: barra lateral, buscador, menú de administración y
 * un tablero de inicio con gráficos de capacidad. Nada de eso le sirve a alguien
 * que vino a usar una computadora por un rato — es vocabulario y navegación de
 * un producto distinto. Acá la barra es una sola línea y la pantalla que sigue
 * está centrada y sola.
 *
 * ------------------------------------------------------------------------
 * LAS VISTAS SON LAS MISMAS
 * ------------------------------------------------------------------------
 *
 * El soporte y el perfil que cuelgan de `/ciber` son **exactamente los mismos
 * componentes** que usa el panel; lo único que cambia es el marco. Mantener una
 * segunda pantalla para editar el mismo nombre, o para escribir el mismo ticket,
 * es mantener dos cosas que se desincronizan — y la que se olvida es siempre la
 * del cliente, que es la que menos se mira.
 *
 * El ancho es generoso (1180) porque acá adentro conviven cosas de anchos muy
 * distintos: el soporte lleva conversaciones y adjuntos, y la pantalla de elegir
 * máquina son TRES columnas. Cada pantalla se estrecha por su cuenta ahí
 * adentro, que es donde esa decisión corresponde; lo que el marco no puede hacer
 * es poner un techo que las obligue a apilarse en un escritorio.
 */
function MarcoDelCliente () {
  return (
    // La misma escenografía que la portada y que las pantallas de alta: quien
    // entró viene de ahí, y cambiarle el decorado al pasar de una a otra se lee
    // como haber salido del sitio. El panel de administración NO la lleva: ahí
    // adentro se trabaja, y la ciudad de fondo compite con el dato.
    <Box className="piel-ciber" sx={{ minHeight: '100vh' }}>
      <FondoDelCiber />
      <BarraDelCiber />
      <Box sx={{ maxWidth: 1180, mx: 'auto', p: { xs: 2, sm: 3 }, pb: 6 }}>
        <Outlet />
      </Box>
    </Box>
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
