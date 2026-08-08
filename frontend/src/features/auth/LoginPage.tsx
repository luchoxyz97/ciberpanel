import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useNavigate, useLocation } from 'react-router-dom'
import { Box, Paper, TextField, Button, Typography, Alert, Container } from '@mui/material'
import { authApi } from '../../api/endpoints'
import { ApiError } from '../../api/client'
import { useAuthStore, takeLogoutReason, setLogoutReason } from '../../auth/store'
import { usePanelName } from '../../app/usePanelName'
import { queryClient } from '../../app/queryClient'
import { AUTH_ME_KEY } from '../../auth/useAuthMe'
import { errorMessage } from '../../shared/errorMessage'

const schema = z.object({
  email: z.string().email('Email inválido'),
  password: z.string().min(1, 'Requerida')
})
type FormValues = z.infer<typeof schema>

export function LoginPage () {
  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormValues>({ resolver: zodResolver(schema) })
  const [error, setError] = useState<string | null>(null)
  const setSession = useAuthStore((s) => s.setSession)
  const navigate = useNavigate()
  const location = useLocation() as { state?: { from?: { pathname: string } } }
  // Se pide sin autenticar (`/settings/public`): es lo único que el panel
  // muestra antes de que exista un token.
  const panelName = usePanelName()
  // Por qué terminó la sesión anterior, si terminó sola. Se lee una sola vez al
  // montar: si no, recargar el login repetiría el cartel para siempre.
  const [notice] = useState(() => takeLogoutReason())

  async function onSubmit (values: FormValues) {
    setError(null)
    try {
      const data = await authApi.login(values.email, values.password)
      setSession(data.access_token, data.refresh_token, data.user)
      // La respuesta del login ES `/auth/me` recién traído: sembrar la entrada
      // evita repetir el mismo pedido apenas monta el `AuthGuard`.
      queryClient.setQueryData(AUTH_ME_KEY, data.user)
      navigate(location.state?.from?.pathname || '/', { replace: true })
    } catch (e) {
      // Credenciales correctas pero cuenta suspendida: no es un error del
      // formulario, es el estado de la cuenta. Tiene pantalla propia.
      if (e instanceof ApiError && e.code === 'ACCOUNT_SUSPENDED') {
        setLogoutReason('suspended')
        navigate('/suspended', { replace: true })
        return
      }
      setError(errorMessage(e, 'No se pudo iniciar sesión'))
    }
  }

  return (
    <Box sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', bgcolor: 'background.default' }}>
      <Container maxWidth="xs">
        <Paper variant="outlined" sx={{ p: { xs: 3, sm: 4 } }}>
          <Typography variant="h5" gutterBottom>{panelName}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 3 }}>Iniciá sesión para continuar</Typography>
          {/* `suspended` no aparece acá: tiene su propia pantalla, y el
              `AuthGuard` manda para allá antes de llegar al login. */}
          {notice === 'expired' && (
            <Alert severity="info" sx={{ mb: 2 }}>Tu sesión finalizó. Ingresá de nuevo.</Alert>
          )}
          {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
          <Box component="form" onSubmit={handleSubmit(onSubmit)} noValidate>
            <TextField
              label="Email" fullWidth margin="normal" autoComplete="username"
              error={Boolean(errors.email)} helperText={errors.email?.message}
              {...register('email')}
            />
            <TextField
              label="Contraseña" type="password" fullWidth margin="normal" autoComplete="current-password"
              error={Boolean(errors.password)} helperText={errors.password?.message}
              {...register('password')}
            />
            <Button type="submit" variant="contained" fullWidth size="large" sx={{ mt: 2 }} disabled={isSubmitting}>
              Ingresar
            </Button>
          </Box>
        </Paper>
      </Container>
    </Box>
  )
}
