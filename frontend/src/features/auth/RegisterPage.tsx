import { useState } from 'react'
import { Link as RouterLink, Navigate, useNavigate } from 'react-router-dom'
import { Alert, Box, Button, Link, Stack, TextField, Typography } from '@mui/material'
import PersonAddIcon from '@mui/icons-material/PersonAddAltOutlined'
import { authApi } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { usePublicSettings } from '../../app/usePanelName'
import { useI18nStore } from '../../i18n/store'
import { useThemeStore } from '../../theme/themeStore'
import { useT } from '../../i18n/t'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { errorMessage, erroresPorCampo } from '../../shared/errorMessage'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { PublicLayout } from './PublicLayout'
import { BeneficiosPanel } from './BeneficiosPanel'

const PASSWORD_MIN = 10

/**
 * Alta de cuenta.
 *
 * La respuesta del backend es **siempre la misma** exista o no la dirección, así
 * que esta pantalla no puede decir "ese correo ya está registrado" — y no es una
 * limitación a compensar: decirlo convertiría el formulario en un detector de
 * cuentas. Lo que se muestra es a dónde mirar ahora, que es lo que el usuario
 * necesita en los dos casos.
 */
export function RegisterPage () {
  const t = useT()
  const navigate = useNavigate()
  const accessToken = useAuthStore((s) => s.accessToken)
  const locale = useI18nStore((s) => s.locale)
  const themeId = useThemeStore((s) => s.id)
  const captcha = useRecaptcha()
  const settings = usePublicSettings()

  const [form, setForm] = useState({ email: '', password: '', full_name: '', promo_code: '' })
  const [error, setError] = useState<string | null>(null)
  const [campos, setCampos] = useState<Record<string, string>>({})
  const [enviando, setEnviando] = useState(false)

  if (accessToken) return <Navigate to="/" replace />

  const dominios = (settings.data?.allowed_email_domains || '').split(',').map((d) => d.trim()).filter(Boolean)

  // El interruptor ya viene combinado con "¿hay SMTP?": sin correo el alta no
  // podría completarse nunca, así que no se ofrece el formulario.
  const abierto = settings.data?.registration_enabled !== false

  async function onSubmit (e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setCampos({})
    setEnviando(true)
    try {
      await authApi.register({
        email: form.email.trim(),
        password: form.password,
        full_name: form.full_name.trim(),
        locale,
        // Los dos salen de los stores, que es lo que escriben los desplegables
        // de la barra de arriba. Sin esto, la cuenta nacería con el tema por
        // defecto de la columna y el primer login desharía lo que la persona
        // acababa de elegir en esta misma pantalla.
        theme: themeId,
        promo_code: form.promo_code.trim() || undefined,
        captcha_token: await captcha.ejecutar('register')
      })
      // El email viaja por `state` para que la pantalla siguiente pueda decir a
      // dónde se mandó el correo y ofrecer reenviarlo.
      navigate('/verify-pending', { replace: true, state: { email: form.email.trim() } })
    } catch (err) {
      setError(errorMessage(err))
      setCampos(erroresPorCampo(err))
    } finally {
      setEnviando(false)
    }
  }

  if (!abierto && settings.isFetched) {
    return (
      <PublicLayout icon={<PersonAddIcon color="primary" />} title={t('auth.register.title')}>
        <Alert severity="info">{t('auth.register.disabled')}</Alert>
        <Box><Link component={RouterLink} to="/login">{t('auth.register.login')}</Link></Box>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout
      icon={<PersonAddIcon color="primary" />}
      title={t('auth.register.title')}
      aside={<BeneficiosPanel />}
    >
      <Typography variant="body2" color="text.secondary">{t('auth.register.subtitle')}</Typography>

      <form onSubmit={onSubmit} noValidate>
        <Stack spacing={2}>
          <ErrorAlert error={error} onClose={() => setError(null)} />

          <TextField
            label={t('auth.register.fullName')}
            value={form.full_name}
            onChange={(e) => setForm({ ...form, full_name: e.target.value })}
            error={Boolean(campos.full_name)}
            helperText={campos.full_name}
            autoComplete="name"
            autoFocus
            required
          />

          <TextField
            label={t('common.form.email')}
            type="email"
            value={form.email}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            error={Boolean(campos.email)}
            helperText={campos.email || (dominios.length ? t('auth.register.allowedDomains', { domains: dominios.join(', ') }) : undefined)}
            autoComplete="email"
            required
          />

          <TextField
            label={t('common.form.password')}
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            error={Boolean(campos.password)}
            helperText={campos.password || t('auth.register.passwordHint', { n: PASSWORD_MIN })}
            autoComplete="new-password"
            required
          />

          <TextField
            label={`${t('auth.register.promoCode')} (${t('common.form.optional')})`}
            value={form.promo_code}
            onChange={(e) => setForm({ ...form, promo_code: e.target.value.toUpperCase() })}
            error={Boolean(campos.promo_code)}
            helperText={campos.promo_code || t('auth.register.promoHint')}
            // Los códigos se comparan sin distinguir mayúsculas, pero se
            // muestran en mayúscula porque así se publican.
            inputProps={{ style: { textTransform: 'uppercase' } }}
          />

          <Button type="submit" variant="contained" size="large" disabled={enviando}>
            {enviando ? t('common.state.sending') : t('auth.register.submit')}
          </Button>

          <Typography variant="body2" color="text.secondary">
            {t('auth.register.haveAccount')}{' '}
            <Link component={RouterLink} to="/login">{t('auth.register.login')}</Link>
          </Typography>
        </Stack>
      </form>
    </PublicLayout>
  )
}
