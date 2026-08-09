import { useState } from 'react'
import { Link as RouterLink, useSearchParams } from 'react-router-dom'
import { Alert, Box, Button, Stack, TextField, Typography } from '@mui/material'
import LockResetIcon from '@mui/icons-material/LockResetOutlined'
import CheckCircleIcon from '@mui/icons-material/CheckCircleOutlined'
import { authApi } from '../../api/endpoints'
import { useT } from '../../i18n/t'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { errorMessage, erroresPorCampo } from '../../shared/errorMessage'
import { PublicLayout } from './PublicLayout'

const PASSWORD_MIN = 10

/** Elegir la contraseña nueva con el token del correo. */
export function ResetPasswordPage () {
  const t = useT()
  const [params] = useSearchParams()
  const token = params.get('token') || ''

  const [form, setForm] = useState({ password: '', repeat: '' })
  const [error, setError] = useState<string | null>(null)
  const [campos, setCampos] = useState<Record<string, string>>({})
  const [enviando, setEnviando] = useState(false)
  const [listo, setListo] = useState(false)

  const noCoincide = form.repeat.length > 0 && form.password !== form.repeat

  async function onSubmit (e: React.FormEvent) {
    e.preventDefault()
    if (noCoincide) return
    setError(null)
    setCampos({})
    setEnviando(true)
    try {
      await authApi.resetPassword(token, form.password)
      setListo(true)
    } catch (err) {
      setError(errorMessage(err))
      setCampos(erroresPorCampo(err))
    } finally {
      setEnviando(false)
    }
  }

  if (!token) {
    return (
      <PublicLayout icon={<LockResetIcon color="primary" />} title={t('auth.reset.title')}>
        <Alert severity="error">{t('auth.reset.noToken')}</Alert>
        <Box>
          <Button component={RouterLink} to="/forgot" variant="contained">{t('auth.forgot.title')}</Button>
        </Box>
      </PublicLayout>
    )
  }

  if (listo) {
    return (
      <PublicLayout icon={<CheckCircleIcon color="success" />} title={t('auth.reset.okTitle')}>
        <Typography variant="body1" color="text.secondary">{t('auth.reset.okBody')}</Typography>
        <Box>
          <Button component={RouterLink} to="/login" variant="contained">{t('auth.verify.goToLogin')}</Button>
        </Box>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout icon={<LockResetIcon color="primary" />} title={t('auth.reset.title')}>
      <form onSubmit={onSubmit} noValidate>
        <Stack spacing={2}>
          <ErrorAlert error={error} onClose={() => setError(null)} />

          <TextField
            label={t('auth.reset.newPassword')}
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            error={Boolean(campos.password)}
            helperText={campos.password || t('auth.register.passwordHint', { n: PASSWORD_MIN })}
            autoComplete="new-password"
            autoFocus
            required
          />

          <TextField
            label={t('auth.reset.repeat')}
            type="password"
            value={form.repeat}
            onChange={(e) => setForm({ ...form, repeat: e.target.value })}
            error={noCoincide}
            helperText={noCoincide ? t('auth.reset.mismatch') : undefined}
            autoComplete="new-password"
            required
          />

          <Button type="submit" variant="contained" size="large" disabled={enviando || noCoincide || !form.password}>
            {enviando ? t('common.state.saving') : t('auth.reset.submit')}
          </Button>
        </Stack>
      </form>
    </PublicLayout>
  )
}
