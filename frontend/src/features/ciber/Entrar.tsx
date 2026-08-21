import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Alert, Box, Button, CircularProgress, Stack, TextField, Typography } from '@mui/material'
import ComputerIcon from '@mui/icons-material/ComputerOutlined'
import { apiRequest } from '../../api/client'
import { useAuthStore, type AuthUser } from '../../auth/store'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { errorMessage } from '../../shared/errorMessage'

/**
 * Entrar al ciber. Un campo y un botón.
 *
 * ------------------------------------------------------------------------
 * NO HAY CONTRASEÑA, Y NO ES UN ATAJO
 * ------------------------------------------------------------------------
 *
 * El cliente llega desde un teléfono, muchas veces por primera vez y casi
 * siempre apurado — tiene que hacer un trámite. Pedirle que invente una
 * contraseña, la escriba dos veces en un teclado en pantalla, espere un correo
 * de verificación y recién ahí entre, es perderlo antes de que vea el producto.
 *
 * Con el enlace da su correo y entra. La cuenta existe igual — que es lo que
 * hace falta para que pueda recuperar su saldo, discutir un pago y pedir
 * soporte — pero no tiene que administrar ninguna credencial.
 *
 * ------------------------------------------------------------------------
 * EL CANJE ES POST Y NO GET
 * ------------------------------------------------------------------------
 *
 * Esta misma pantalla atiende `/entrar/:token`. El enlace del correo trae el
 * token en la URL, pero canjearlo es un POST que dispara esta pantalla, no el
 * simple hecho de abrirla con un GET: un GET lo ejecuta cualquier cosa que
 * precargue la URL — el antivirus del correo, el preview de un mensajero — y
 * como el enlace es de un solo uso, el usuario abriría un enlace ya gastado sin
 * haber hecho nada.
 */
export function Entrar () {
  const { token } = useParams()
  const navigate = useNavigate()
  const setSession = useAuthStore((s) => s.setSession)
  // El backend exige captcha en este endpoint, y con razon: es la unica puerta
  // del ciber y sin el, cualquiera puede usarlo para mandarle correo a
  // direcciones ajenas. La accion `magic_link` tiene que coincidir con la que
  // espera el middleware: reCAPTCHA v3 la verifica del lado del servidor, asi
  // que un nombre distinto se rechaza.
  const captcha = useRecaptcha()

  const [email, setEmail] = useState('')
  const [enviado, setEnviado] = useState(false)
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Si viene con token, se canjea solo y se entra.
  useEffect(() => {
    if (!token) return
    setCargando(true)
    apiRequest<{ access_token: string, refresh_token: string, user: AuthUser }>('/auth/enlace/canjear', {
      method: 'POST', body: { token }
    })
      .then((r) => {
        setSession(r.access_token, r.refresh_token, r.user)
        navigate('/ciber', { replace: true })
      })
      .catch((e) => setError(errorMessage(e, 'Ese enlace ya no sirve. Pedí uno nuevo.')))
      .finally(() => setCargando(false))
  }, [token, navigate, setSession])

  async function pedir () {
    setCargando(true)
    setError(null)
    try {
      await apiRequest('/auth/enlace', {
        method: 'POST',
        body: { email, captcha_token: await captcha.ejecutar('magic_link') }
      })
      setEnviado(true)
    } catch (e) {
      setError(errorMessage(e, 'No se pudo mandar el enlace'))
    } finally {
      setCargando(false)
    }
  }

  if (token && cargando) {
    return (
      <Centrado><Stack alignItems="center" spacing={2}><CircularProgress /><Typography>Entrando…</Typography></Stack></Centrado>
    )
  }

  return (
    <Centrado>
      <Stack spacing={3} sx={{ width: '100%', maxWidth: 380, textAlign: 'center' }}>
        <Box>
          <ComputerIcon sx={{ fontSize: 56, color: 'primary.main' }} />
          <Typography variant="h5" sx={{ mt: 1, fontWeight: 600 }}>Una compu por un rato</Typography>
        </Box>

        {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}

        {enviado
          ? (
            // El mensaje es el mismo exista o no el correo: si cambiara,
            // cualquiera podría averiguar quién tiene cuenta probando
            // direcciones. Es la misma política que el resto del panel.
            <Alert severity="success">
              Si esa dirección existe, te mandamos el enlace. Abrilo desde este mismo
              teléfono.
            </Alert>
            )
          : (
            <>
              <TextField
                fullWidth type="email" label="Tu correo" value={email}
                onChange={(e) => setEmail(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && email) pedir() }}
                autoComplete="email" inputMode="email"
              />
              <Button
                size="large" variant="contained" disabled={!email || cargando}
                onClick={pedir} sx={{ py: 1.5, borderRadius: 3 }}
              >
                {cargando ? 'Mandando…' : 'Entrar'}
              </Button>
              <Typography variant="caption" color="text.secondary">
                Te mandamos un enlace. No hace falta contraseña.
              </Typography>
            </>
            )}
      </Stack>
    </Centrado>
  )
}

function Centrado ({ children }: { children: React.ReactNode }) {
  return (
    <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh', p: 3 }}>
      {children}
    </Box>
  )
}
