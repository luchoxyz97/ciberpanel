import { useEffect, useRef, useState } from 'react'
import { Link as RouterLink, useSearchParams } from 'react-router-dom'
import { Alert, Box, Button, CircularProgress, Stack, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircleOutlined'
import ErrorIcon from '@mui/icons-material/ErrorOutline'
import { authApi } from '../../api/endpoints'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'
import { errorMessage } from '../../shared/errorMessage'
import { PublicLayout } from './PublicLayout'

/**
 * La pantalla a la que lleva el enlace del correo.
 *
 * **No inicia sesión.** Devolver tokens desde un clic los dejaría en el
 * historial del navegador y en el `Referer` de cualquier recurso externo de la
 * página; el usuario entra por el login como siempre.
 *
 * El `useRef` no es una precaución teórica: en desarrollo, `StrictMode` monta
 * los efectos dos veces, y como el token es de un solo uso el segundo intento
 * mostraría "el enlace ya se usó" sobre una verificación que acababa de salir
 * bien.
 */
export function VerifyEmailPage () {
  const t = useT()
  const { credito } = useFormato()
  const [params] = useSearchParams()
  const token = params.get('token') || ''

  const [estado, setEstado] = useState<'verificando' | 'ok' | 'error'>(token ? 'verificando' : 'error')
  const [error, setError] = useState<string | null>(token ? null : t('auth.reset.noToken'))
  const [promo, setPromo] = useState<{ credits: number, code: string } | null>(null)
  const yaIntentado = useRef(false)

  useEffect(() => {
    if (!token || yaIntentado.current) return
    yaIntentado.current = true

    authApi.verify(token)
      .then((r) => {
        setEstado('ok')
        if (r.promo_credits && r.promo_code) setPromo({ credits: r.promo_credits, code: r.promo_code })
      })
      .catch((err) => {
        setEstado('error')
        setError(errorMessage(err))
      })
  }, [token])

  if (estado === 'verificando') {
    return (
      <PublicLayout title={t('auth.verify.checking')}>
        <Box sx={{ display: 'grid', placeItems: 'center', py: 3 }}><CircularProgress /></Box>
      </PublicLayout>
    )
  }

  if (estado === 'error') {
    return (
      <PublicLayout icon={<ErrorIcon color="error" />} title={t('auth.verify.errorTitle')}>
        <Alert severity="error">{error}</Alert>
        <Box>
          <Button component={RouterLink} to="/login" variant="contained">
            {t('auth.verify.goToLogin')}
          </Button>
        </Box>
      </PublicLayout>
    )
  }

  return (
    <PublicLayout icon={<CheckCircleIcon color="success" />} title={t('auth.verify.okTitle')}>
      <Stack spacing={2}>
        <Typography variant="body1" color="text.secondary">{t('auth.verify.okBody')}</Typography>
        {promo && (
          <Alert severity="success">
            {/* Son CRÉDITOS: con `monto` se redondeaban a dos decimales, así que
                el número de la bienvenida no coincidía con el saldo que la persona
                encontraba al entrar. */}
            {t('auth.verify.promo', { credits: credito(promo.credits), code: promo.code })}
          </Alert>
        )}
        <Box>
          <Button component={RouterLink} to="/login" variant="contained">
            {t('auth.verify.goToLogin')}
          </Button>
        </Box>
      </Stack>
    </PublicLayout>
  )
}
