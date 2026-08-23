import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { useNavigate, useLocation, Link as RouterLink } from 'react-router-dom'
import { Box, TextField, Button, Typography, Alert, Link, Stack } from '@mui/material'
import LoginIcon from '@mui/icons-material/LoginOutlined'
import { authApi } from '../../api/endpoints'
import { ApiError } from '../../api/client'
import { useAuthStore, takeLogoutReason, setLogoutReason } from '../../auth/store'
import { usePublicSettings } from '../../app/usePanelName'
import { PublicLayout } from './PublicLayout'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { queryClient } from '../../app/queryClient'
import { AUTH_ME_KEY } from '../../auth/useAuthMe'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'

// Los mensajes de validación se resuelven al construir el schema, dentro del
// componente, para que sigan al idioma. Si vivieran a nivel de módulo quedarían
// congelados en el idioma que hubiera al importar el archivo.
function hacerSchema (t: (k: string) => string) {
  return z.object({
    email: z.string().email(t('auth.login.emailInvalid')),
    password: z.string().min(1, t('auth.login.passwordRequired'))
  })
}

export function LoginPage () {
  const t = useT()
  const schema = hacerSchema(t)
  type FormValues = z.infer<typeof schema>

  const { register, handleSubmit, formState: { errors, isSubmitting } } = useForm<FormValues>({ resolver: zodResolver(schema) })
  const [error, setError] = useState<string | null>(null)
  const setSession = useAuthStore((s) => s.setSession)
  const navigate = useNavigate()
  const location = useLocation() as { state?: { from?: { pathname: string } } }
  // Se pide sin autenticar (`/settings/public`): es lo único que el panel
  // muestra antes de que exista un token. Acá se usa solo para saber si ofrecer
  // el enlace de registro; la marca la pinta la barra de `PublicLayout`.
  const settings = usePublicSettings()
  // Por qué terminó la sesión anterior, si terminó sola. Se lee una sola vez al
  // montar: si no, recargar el login repetiría el cartel para siempre.
  const [notice] = useState(() => takeLogoutReason())
  const captcha = useRecaptcha()

  async function onSubmit (values: FormValues) {
    setError(null)
    try {
      // El token se pide ACÁ y no al montar: dura dos minutos, y quien tarda
      // en escribir la contraseña recibiría «no pudimos verificar que no seas un
      // robot» sobre credenciales correctas.
      const data = await authApi.login(values.email, values.password, await captcha.ejecutar('login'))
      setSession(data.access_token, data.refresh_token, data.user)
      // La respuesta del login ES `/auth/me` recién traído: sembrar la entrada
      // evita repetir el mismo pedido apenas monta el `AuthGuard`.
      queryClient.setQueryData(AUTH_ME_KEY, data.user)
      // A dónde va cada uno.
      //
      // El cliente del ciber va a `/ciber`, que es un botón y nada más; quien
      // administra va al panel. Sin esto, alguien que entra a usar una compu por
      // quince minutos aterriza en el tablero de un panel de VPS — gráficos de
      // capacidad, listado de máquinas, menú de administración — y tiene que
      // adivinar dónde está lo suyo.
      //
      // `vms.read.all` como señal y no el nombre del rol: es un permiso que sólo
      // tiene quien administra, y preguntar por el permiso en vez de por el rol
      // es lo que hace que un rol nuevo funcione sin tocar esta línea.
      const administra = (data.user.permissions || []).includes('vms.read.all')
      navigate(location.state?.from?.pathname || (administra ? '/panel' : '/ciber'), { replace: true })
    } catch (e) {
      // Credenciales correctas pero cuenta suspendida: no es un error del
      // formulario, es el estado de la cuenta. Tiene pantalla propia.
      if (e instanceof ApiError && e.code === 'ACCOUNT_SUSPENDED') {
        setLogoutReason('suspended')
        navigate('/suspended', { replace: true })
        return
      }
      // Y la que le falta verificar el correo: tampoco es un error del
      // formulario, y sobre todo NO es lo mismo que una suspensión — acá hay
      // algo que el usuario puede hacer, y la pantalla se lo ofrece. El email va
      // por `state` para poder reenviar el correo desde allá.
      if (e instanceof ApiError && e.code === 'EMAIL_NOT_VERIFIED') {
        navigate('/verify-pending', { replace: true, state: { email: values.email } })
        return
      }
      setError(errorMessage(e))
    }
  }

  return (
    // `maxWidth="xs"`: el mismo ancho que tenía con marco propio. El nombre del
    // panel ya no se repite acá adentro porque está en la barra, ahora con el
    // isotipo al lado.
    <PublicLayout icon={<LoginIcon color="primary" />} title={t('auth.login.title')} maxWidth="xs">
      {/* `suspended` no aparece acá: tiene su propia pantalla, y el
          `AuthGuard` manda para allá antes de llegar al login. */}
      {notice === 'expired' && (
        <Alert severity="info">{t('auth.session.expired')}</Alert>
      )}
      {error && <Alert severity="error">{error}</Alert>}
      <Box component="form" onSubmit={handleSubmit(onSubmit)} noValidate>
        <TextField
          label={t('common.form.email')} fullWidth margin="normal" autoComplete="username"
          error={Boolean(errors.email)} helperText={errors.email?.message}
          {...register('email')}
        />
        <TextField
          label={t('common.form.password')} type="password" fullWidth margin="normal" autoComplete="current-password"
          error={Boolean(errors.password)} helperText={errors.password?.message}
          {...register('password')}
        />
        <Button type="submit" variant="contained" fullWidth size="large" sx={{ mt: 2 }} disabled={isSubmitting}>
          {t('auth.login.submit')}
        </Button>
      </Box>

      <Stack spacing={0.5}>
        <Typography variant="body2">
          <Link component={RouterLink} to="/forgot">{t('auth.login.forgot')}</Link>
        </Typography>
        {/* El botón de registro solo si el alta está abierta Y hay correo
            configurado — el backend ya combina las dos cosas en ese campo.
            Ofrecer un camino que termina en un formulario condenado a fallar
            es peor que no ofrecerlo. */}
        {settings.data?.registration_enabled && (
          <Typography variant="body2" color="text.secondary">
            {t('auth.login.noAccount')}{' '}
            <Link component={RouterLink} to="/register">{t('auth.login.register')}</Link>
          </Typography>
        )}
      </Stack>
    </PublicLayout>
  )
}
