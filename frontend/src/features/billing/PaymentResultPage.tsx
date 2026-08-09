import { useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Alert, Box, Button, Card, CardContent, CircularProgress, Stack, Typography } from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircleOutline'
import HourglassIcon from '@mui/icons-material/HourglassEmptyOutlined'
import ErrorIcon from '@mui/icons-material/ErrorOutline'

import { paymentsApi } from '../../api/endpoints'
import { qk } from '../../shared/queryKeys'
import { PageHeader } from '../../shared/PageHeader'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'

/**
 * A dónde vuelve el usuario después de pagar.
 *
 * ------------------------------------------------------------------------
 * ESTA PANTALLA NO ACREDITA NADA
 * ------------------------------------------------------------------------
 *
 * El saldo lo mueve el webhook, que es un canal distinto del navegador. Esta
 * vuelta puede no ocurrir nunca —el usuario cierra la pestaña— y puede ocurrir
 * ANTES que el aviso, que es el caso normal: Mercado Pago redirige enseguida y
 * notifica un instante después.
 *
 * Por eso `GET /payments/:id` no es una lectura pasiva: si la fila sigue
 * pendiente, el backend le pregunta a Mercado Pago por el estado real. Esta
 * pantalla es, entonces, la red que rescata un aviso perdido — y cae justo en el
 * momento en que al usuario más le importa.
 *
 * El sondeo dura poco a propósito. Si a los ~15 segundos el pago sigue
 * pendiente, casi seguro no es una demora del aviso sino un medio de pago que
 * tarda de verdad (transferencia, efectivo), y ahí lo correcto es decirle que se
 * puede ir tranquilo y no dejarlo mirando una ruedita.
 */
/** Seis sondeos de 3 s. Ver el comentario de `refetchInterval`. */
const MAX_SONDEOS = 6

export function PaymentResultPage () {
  const t = useT()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { monto } = useFormato()
  const [params] = useSearchParams()

  const id = Number(params.get('pago'))

  const query = useQuery({
    queryKey: qk.payment(id),
    queryFn: () => paymentsApi.get(id),
    enabled: Number.isInteger(id) && id > 0,
    // Cada consulta reconcilia contra Mercado Pago del lado del servidor, así
    // que esto no es solo refrescar: es REINTENTAR. Y se corta a las seis, o
    // sea unos quince segundos: pasado eso el pago no está demorado, está
    // pendiente de verdad, y seguir sondeando solo gasta pedidos.
    refetchInterval: (q) =>
      (q.state.data?.status === 'pending' && q.state.dataUpdateCount < MAX_SONDEOS ? 3000 : false),
    refetchIntervalInBackground: false
  })

  const pago = query.data

  // Apenas se aprueba, el saldo de la barra superior y del tablero cambió. En
  // un efecto y no en el render: invalidar durante el render dispara otro
  // render y react-query lo puede repetir en bucle.
  useEffect(() => {
    if (pago?.status === 'approved') qc.invalidateQueries({ queryKey: qk.billingMe })
  }, [pago?.status, qc])

  const volver = (
    <Button variant="contained" onClick={() => navigate('/creditos')}>
      {t('billing.topup.backToCredits')}
    </Button>
  )

  return (
    <Box>
      <PageHeader title={t('billing.topup.resultTitle')} />

      <Card sx={{ maxWidth: 640 }}>
        <CardContent>
          {query.isPending && (
            <Stack direction="row" spacing={2} alignItems="center">
              <CircularProgress size={24} />
              <Typography>{t('common.state.loading')}</Typography>
            </Stack>
          )}

          {query.isError && (
            <Stack spacing={2}>
              <Alert severity="error">{t('billing.topup.resultUnknown')}</Alert>
              {volver}
            </Stack>
          )}

          {pago && (
            <Stack spacing={2.5}>
              <Stack direction="row" spacing={1.5} alignItems="center">
                {pago.status === 'approved' && <CheckCircleIcon color="success" fontSize="large" />}
                {pago.status === 'pending' && <HourglassIcon color="warning" fontSize="large" />}
                {!['approved', 'pending'].includes(pago.status) && <ErrorIcon color="error" fontSize="large" />}
                <Typography variant="h6">{t(`billing.topup.status.${pago.status}`)}</Typography>
              </Stack>

              {pago.status === 'approved' && (
                <Alert severity="success">
                  {t('billing.topup.approvedDetail', { credits: monto(pago.credits) })}
                </Alert>
              )}

              {pago.status === 'pending' && (
                <Alert severity="info">{t('billing.topup.pendingDetail')}</Alert>
              )}

              {!['approved', 'pending'].includes(pago.status) && (
                <Alert severity="warning">{t('billing.topup.failedDetail')}</Alert>
              )}

              <Typography variant="body2" color="text.secondary">
                {t('billing.topup.resultAmount', {
                  credits: monto(pago.credits),
                  amount: `${monto(pago.amount)} ${pago.currency}`
                })}
              </Typography>

              {volver}
            </Stack>
          )}
        </CardContent>
      </Card>
    </Box>
  )
}
