import { useState } from 'react'
import { Link as RouterLink } from 'react-router-dom'
import { Alert, Box, Button, Link, Stack, TextField, Typography } from '@mui/material'
import LockResetIcon from '@mui/icons-material/LockResetOutlined'
import { authApi } from '../../api/endpoints'
import { useT } from '../../i18n/t'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { PublicLayout } from './PublicLayout'

/**
 * Pedir el enlace de recuperación.
 *
 * Siempre muestra el mismo mensaje de éxito, exista o no la cuenta. El backend
 * además hace su trabajo **después** de responder, así que ni la respuesta ni el
 * tiempo que tarda dicen nada sobre si la dirección está registrada.
 */
export function ForgotPasswordPage () {
  const t = useT()
  const [email, setEmail] = useState('')
  const [enviado, setEnviado] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const captcha = useRecaptcha()

  async function onSubmit (e: React.FormEvent) {
    e.preventDefault()
    setEnviando(true)
    try {
      await authApi.forgotPassword(email.trim(), await captcha.ejecutar('forgot'))
    } catch {
      // Un error acá tampoco se muestra: el único fallo posible es el rate
      // limit, y distinguirlo del caso normal delataría que la dirección existe.
    } finally {
      setEnviado(true)
      setEnviando(false)
    }
  }

  return (
    <PublicLayout icon={<LockResetIcon color="primary" />} title={t('auth.forgot.title')}>
      {enviado
        ? (
          <Stack spacing={2}>
            <Alert severity="success">{t('auth.forgot.sent')}</Alert>
            <Box><Link component={RouterLink} to="/login">{t('auth.verifyPending.backToLogin')}</Link></Box>
          </Stack>
          )
        : (
          <form onSubmit={onSubmit} noValidate>
            <Stack spacing={2}>
              <Typography variant="body2" color="text.secondary">{t('auth.forgot.subtitle')}</Typography>
              <TextField
                label={t('common.form.email')}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                autoFocus
                required
              />
              <Button type="submit" variant="contained" size="large" disabled={enviando || !email.trim()}>
                {enviando ? t('common.state.sending') : t('auth.forgot.submit')}
              </Button>
              <Box><Link component={RouterLink} to="/login">{t('auth.verifyPending.backToLogin')}</Link></Box>
            </Stack>
          </form>
          )}
    </PublicLayout>
  )
}
