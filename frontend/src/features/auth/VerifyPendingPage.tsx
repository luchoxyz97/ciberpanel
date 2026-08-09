import { useState } from 'react'
import { Link as RouterLink, useLocation } from 'react-router-dom'
import { Alert, Box, Button, Link, Stack, Typography } from '@mui/material'
import MarkEmailUnreadIcon from '@mui/icons-material/MarkEmailUnreadOutlined'
import { authApi } from '../../api/endpoints'
import { takeLogoutReason } from '../../auth/store'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'
import { useRecaptcha } from '../../shared/useRecaptcha'
import { PublicLayout } from './PublicLayout'

/**
 * "Revisá tu correo".
 *
 * Se llega por dos caminos: recién registrado (con el email en el `state` de la
 * navegación) o intentando entrar con una cuenta sin verificar, donde el cliente
 * HTTP cortó la sesión con `EMAIL_NOT_VERIFIED`.
 *
 * El reenvío responde lo mismo exista o no la cuenta, así que el mensaje de
 * éxito está redactado para ser cierto en los dos casos.
 */
export function VerifyPendingPage () {
  const t = useT()
  const location = useLocation()
  const email = (location.state as { email?: string } | null)?.email || ''

  const [reenviado, setReenviado] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const captcha = useRecaptcha()

  // Se consume el motivo para que el login no repita el cartel más tarde.
  takeLogoutReason()

  async function reenviar () {
    if (!email) return
    setEnviando(true)
    try {
      await authApi.resendVerification(email, await captcha.ejecutar('resend'))
    } catch {
      // Da igual el resultado: la respuesta es genérica por diseño y mostrar un
      // error acá filtraría si la dirección existe.
    } finally {
      setReenviado(true)
      setEnviando(false)
    }
  }

  return (
    <PublicLayout icon={<MarkEmailUnreadIcon color="primary" />} title={t('auth.verifyPending.title')}>
      <Typography variant="body1" color="text.secondary">
        {email
          ? <Trans k="auth.verifyPending.body" v={{ email }} c={{ b: <b /> }} />
          : t('auth.notVerified.body')}
      </Typography>

      <Typography variant="body2" color="text.secondary">
        {t('auth.verifyPending.spam')}
      </Typography>

      {reenviado && <Alert severity="success">{t('auth.verifyPending.resent')}</Alert>}

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        {email && (
          <Button variant="contained" onClick={reenviar} disabled={enviando || reenviado}>
            {enviando ? t('common.state.sending') : t('auth.verifyPending.resend')}
          </Button>
        )}
        <Box sx={{ display: 'flex', alignItems: 'center' }}>
          <Link component={RouterLink} to="/login">{t('auth.verifyPending.backToLogin')}</Link>
        </Box>
      </Stack>
    </PublicLayout>
  )
}
