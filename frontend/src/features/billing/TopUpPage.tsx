import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Chip, Divider, Grid2 as Grid, Stack,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography
} from '@mui/material'
import PaymentsIcon from '@mui/icons-material/PaymentsOutlined'
import RedeemIcon from '@mui/icons-material/RedeemOutlined'
import HandshakeIcon from '@mui/icons-material/HandshakeOutlined'
import SupportIcon from '@mui/icons-material/SupportAgentOutlined'
import MailIcon from '@mui/icons-material/MailOutlined'

import { billingApi, paymentsApi, promoCodesApi, type Payment } from '../../api/endpoints'
// Sólo construcción de strings: no arrastra el chunk de soporte. Ver deepLink.ts.
import { linkNuevoTicket, mailtoRecarga } from '../support/deepLink'
import { qk } from '../../shared/queryKeys'
import { PageHeader } from '../../shared/PageHeader'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { errorMessage } from '../../shared/errorMessage'
import { useToast } from '../../shared/useToast'
import { useFormato, envolverMoneda } from '../../i18n/format'
import { formatBalance } from './formatBalance'
import { Trans } from '../../i18n/Trans'
import { useT } from '../../i18n/t'

/**
 * Cargar saldo.
 *
 * ------------------------------------------------------------------------
 * TRES CAMINOS QUE NO DEPENDEN UNO DEL OTRO
 * ------------------------------------------------------------------------
 *
 * La compra con pasarela **no se renderiza** si el backend contesta
 * `gateway.available: false`, con el mismo criterio que el enlace a «Crear
 * cuenta» cuando no hay SMTP: ofrecer un botón que lleva a un formulario
 * condenado es peor que no mostrarlo.
 *
 * El **pedido manual** aparece cuando el operador lo ofrece (`topup_mode`
 * `manual` o `both`), con los canales que el backend haya podido derivar: ticket
 * precargado y/o `mailto:`. Es lo que hace que un panel sin pasarela siga siendo
 * un panel donde se puede cargar saldo, y no un cartel que dice «escribinos» sin
 * decir a dónde.
 *
 * El canje de códigos **se muestra siempre**: no necesita pasarela, y es
 * justamente el camino por el que una recarga puede salir gratis.
 *
 * El cartel de «no disponible» quedó para el único caso que de verdad es un
 * callejón: sin pasarela Y sin ningún canal manual.
 *
 * ------------------------------------------------------------------------
 * EL IMPORTE QUE SE VE ACÁ ES UNA CUENTA, NO UNA PROMESA
 * ------------------------------------------------------------------------
 *
 * Lo que vale es lo que calcula el servidor: el panel manda cuántos créditos
 * quiere y recibe la URL de pago ya armada. La conversión en vivo es para que el
 * usuario entienda qué está comprando, y por eso usa el mismo `credit_price` que
 * el backend acaba de devolver.
 */

const COLOR_ESTADO: Record<Payment['status'], 'default' | 'success' | 'error' | 'warning'> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'error',
  cancelled: 'default',
  refunded: 'default',
  expired: 'default'
}

export function TopUpPage () {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { conMoneda, monto, credito, fecha } = useFormato()
  const { setToast, toast } = useToast()

  const [error, setError] = useState<string | null>(null)
  const [creditos, setCreditos] = useState('')
  const [codigo, setCodigo] = useState('')

  const methods = useQuery({ queryKey: qk.paymentMethods, queryFn: paymentsApi.methods })
  const summary = useQuery({ queryKey: qk.billingMe, queryFn: billingApi.me })
  const historial = useQuery({
    queryKey: qk.payments({ limit: 10 }),
    queryFn: () => paymentsApi.list({ limit: 10 }),
    // Atado a que `methods` haya respondido, NO a que la pasarela esté prendida.
    // Antes era `enabled === true`, y eso le escondía el historial a quien ya
    // había pagado en cuanto el operador apagaba la pasarela: los pagos viejos
    // no dejan de existir porque hoy no se pueda hacer uno nuevo.
    enabled: methods.data != null
  })

  const m = methods.data
  // El saldo pasa por el MISMO filtro que la barra superior y el panel de inicio:
  // nunca negativo, con la deuda aparte. El formato lo pone `credito()`, igual
  // que en las otras tres pantallas.
  const saldo = summary.data ? formatBalance(summary.data.balance) : null
  const cantidad = Number(creditos)
  const cantidadValida = Number.isFinite(cantidad) && cantidad > 0
  const importe = m && cantidadValida ? cantidad * m.credit_price : 0

  const fueraDeRango = Boolean(m && cantidadValida && (
    (m.min_credits > 0 && cantidad < m.min_credits) ||
    (m.max_credits > 0 && cantidad > m.max_credits)
  ))

  const comprar = useMutation({
    mutationFn: () => paymentsApi.create({ credits: cantidad }),
    onSuccess: (pago) => {
      // Se navega en la MISMA pestaña. Abrir Mercado Pago en una nueva es lo
      // que hace que el bloqueador de ventanas emergentes se coma el pago sin
      // que el usuario entienda por qué no pasó nada.
      window.location.href = pago.init_point
    },
    onError: (e) => setError(errorMessage(e, t('billing.topup.createFailed')))
  })

  const canjear = useMutation({
    mutationFn: () => promoCodesApi.redeem(codigo.trim()),
    onSuccess: (r) => {
      setCodigo('')
      setError(null)
      setToast(t('billing.topup.redeemed', { credits: credito(r.credits), code: r.code }))
      // El saldo cambió: la barra superior y el tablero lo leen de esta clave.
      qc.invalidateQueries({ queryKey: qk.billingMe })
    },
    onError: (e) => setError(errorMessage(e, t('billing.topup.redeemFailed')))
  })

  return (
    <Box>
      <PageHeader title={t('billing.topup.title')} />
      <ErrorAlert error={error} onClose={() => setError(null)} />

      <Grid container spacing={2} sx={{ maxWidth: 980 }}>
        <Grid size={{ xs: 12, md: 7 }}>
          <Stack spacing={2}>
            {m?.gateway.available && (
              <Card>
                <CardContent>
                  <Stack spacing={2.5}>
                    <Stack direction="row" spacing={1.5} alignItems="center">
                      <PaymentsIcon color="action" />
                      <Typography variant="subtitle1">{t('billing.topup.buyTitle')}</Typography>
                    </Stack>

                    <Typography variant="body2" color="text.secondary">
                      {t('billing.topup.rate', {
                        credit: conMoneda(1, m.currency, m.currency_position),
                        price: `${monto(m.credit_price)} ${m.payment_currency}`
                      })}
                    </Typography>

                    <TextField
                      type="number" label={t('billing.topup.credits')} value={creditos}
                      onChange={(e) => setCreditos(e.target.value)}
                      error={fueraDeRango}
                      helperText={
                        fueraDeRango
                          ? t('billing.topup.outOfRange', {
                            min: m.min_credits > 0 ? credito(m.min_credits) : '—',
                            max: m.max_credits > 0 ? credito(m.max_credits) : '—'
                          })
                          : t('billing.topup.creditsHint')
                      }
                    />

                    {/* La conversión, grande y en vivo: es la pregunta que el
                        usuario tiene en la cabeza mientras escribe el número. */}
                    <Box>
                      <Typography variant="caption" color="text.secondary" display="block">
                        {t('billing.topup.youPay')}
                      </Typography>
                      <Typography variant="h5">
                        {cantidadValida ? `${monto(importe)} ${m.payment_currency}` : '—'}
                      </Typography>
                    </Box>

                    <Box>
                      <Button
                        variant="contained" startIcon={<PaymentsIcon />}
                        disabled={!cantidadValida || fueraDeRango || comprar.isPending}
                        onClick={() => { setError(null); comprar.mutate() }}
                      >
                        {comprar.isPending ? t('common.state.sending') : t('billing.topup.payWithMp')}
                      </Button>
                    </Box>

                    <Alert severity="info">{t('billing.topup.creditNotice')}</Alert>
                  </Stack>
                </CardContent>
              </Card>
            )}

            {/* Siempre visible: no depende de la pasarela. */}
            <Card>
              <CardContent>
                <Stack spacing={2.5}>
                  <Stack direction="row" spacing={1.5} alignItems="center">
                    <RedeemIcon color="action" />
                    <Typography variant="subtitle1">{t('billing.topup.promoTitle')}</Typography>
                  </Stack>

                  <Typography variant="body2" color="text.secondary">
                    {t('billing.topup.promoHelp')}
                  </Typography>

                  <Stack direction="row" spacing={1}>
                    <TextField
                      fullWidth size="small" label={t('billing.topup.promoCode')}
                      value={codigo}
                      // En mayúsculas al tipear, igual que en el registro: son
                      // códigos que se copian a mano desde una imagen.
                      onChange={(e) => setCodigo(e.target.value.toUpperCase())}
                      onKeyDown={(e) => { if (e.key === 'Enter' && codigo.trim()) canjear.mutate() }}
                    />
                    <Button
                      variant="outlined"
                      disabled={!codigo.trim() || canjear.isPending}
                      onClick={() => { setError(null); canjear.mutate() }}
                    >
                      {canjear.isPending ? t('common.state.sending') : t('billing.topup.redeem')}
                    </Button>
                  </Stack>
                </Stack>
              </CardContent>
            </Card>

            {/* El camino manual. Sólo cuando el operador lo ofrece, y con los
                canales que el backend haya podido derivar. */}
            {m?.manual.available && (
              <Card>
                <CardContent>
                  <Stack spacing={2.5}>
                    <Stack direction="row" spacing={1.5} alignItems="center">
                      <HandshakeIcon color="action" />
                      <Typography variant="subtitle1">{t('billing.topup.manual.title')}</Typography>
                    </Stack>

                    {/* Lo que escribió el operador manda; el genérico es el
                        respaldo para que la tarjeta nunca quede muda. */}
                    <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'pre-line' }}>
                      {m.manual.instructions || t('billing.topup.manual.defaultHelp')}
                    </Typography>

                    {/* La conversión sólo si hay precio: en 0 no hay nada que
                        convertir y mostrar «0 ARS» sería peor que no mostrar. */}
                    {m.credit_price > 0 && (
                      <Typography variant="body2" color="text.secondary">
                        {t('billing.topup.rate', {
                          credit: conMoneda(1, m.currency, m.currency_position),
                          price: `${monto(m.credit_price)} ${m.payment_currency}`
                        })}
                      </Typography>
                    )}

                    {/* Reutiliza el mismo campo de arriba: con un número escrito,
                        el pedido sale con la cantidad y el importe adentro en vez
                        de «quiero cargar saldo». */}
                    <TextField
                      type="number" size="small" label={t('billing.topup.credits')} value={creditos}
                      onChange={(e) => setCreditos(e.target.value)}
                      helperText={t('billing.topup.manual.creditsHint')}
                    />

                    <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                      {m.manual.channels.includes('ticket') && (
                        <Button
                          variant="contained" startIcon={<SupportIcon />}
                          onClick={() => navigate(linkNuevoTicket({
                            categoria: 'billing',
                            asunto: t('billing.topup.manual.requestSubject'),
                            cuerpo: t('billing.topup.manual.requestBody', {
                              credits: cantidadValida ? credito(cantidad) : '—',
                              amount: cantidadValida && m.credit_price > 0
                                ? `${monto(importe)} ${m.payment_currency}`
                                : '—'
                            })
                          }))}
                        >
                          {t('billing.topup.manual.byTicket')}
                        </Button>
                      )}

                      {m.manual.channels.includes('email') && m.manual.support_email && (
                        <Button
                          variant="outlined" startIcon={<MailIcon />}
                          component="a"
                          href={mailtoRecarga({
                            email: m.manual.support_email,
                            asunto: t('billing.topup.manual.requestSubject'),
                            cuerpo: t('billing.topup.manual.requestBody', {
                              credits: cantidadValida ? credito(cantidad) : '—',
                              amount: cantidadValida && m.credit_price > 0
                                ? `${monto(importe)} ${m.payment_currency}`
                                : '—'
                            })
                          })}
                        >
                          {t('billing.topup.manual.byEmail')}
                        </Button>
                      )}
                    </Stack>
                  </Stack>
                </CardContent>
              </Card>
            )}

            {/* El callejón de verdad: ni pasarela ni canal manual. Antes este
                cartel salía CADA vez que la compra no estaba disponible, y decía
                «escribinos» sin dar con qué. Ahora es el último recurso. */}
            {!m?.gateway.available && !m?.manual.available && (
              <Alert severity="info">{t('billing.topup.notAvailable')}</Alert>
            )}
          </Stack>
        </Grid>

        <Grid size={{ xs: 12, md: 5 }}>
          <Card>
            <CardContent>
              <Typography variant="caption" color="text.secondary" display="block">
                {t('billing.topup.currentBalance')}
              </Typography>
              {/* Por `formatBalance` y no por `conMoneda`, que es lo que había.
                  Eran dos bugs en la misma línea: `conMoneda` aplica la regla de
                  las TARIFAS —seis decimales debajo de 1—, así que un saldo de
                  0,05 se leía «0,050000» acá y «0,05» en la barra superior; y
                  además mostraba el saldo CRUDO, o sea que quien debía plata veía
                  «-0,000471» en este h4 mientras el resto del panel le mostraba
                  0,00 con la deuda al lado. Y lo veía justo acá, que es la página
                  a la que se llega cuando falta saldo. */}
              <Typography variant="h4" sx={{ mb: 2 }}>
                {saldo && summary.data
                  ? envolverMoneda(credito(saldo.display), summary.data.currency, summary.data.currency_position)
                  : '—'}
              </Typography>

              {saldo?.debt != null && summary.data && (
                <Alert severity="error" sx={{ mb: 2 }}>
                  <Trans k="billing.topup.debt" c={{ b: <b /> }}
                    v={{ amount: envolverMoneda(credito(saldo.debt), summary.data.currency, summary.data.currency_position) }} />
                </Alert>
              )}

              {historial.data && historial.data.data.length > 0 && (
                <>
                  <Divider sx={{ my: 1 }} />
                  <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('billing.topup.history')}</Typography>
                  <Table size="small">
                    <TableHead>
                      <TableRow>
                        <TableCell>{t('common.date')}</TableCell>
                        <TableCell align="right">{t('billing.topup.credits')}</TableCell>
                        <TableCell>{t('common.state.label')}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {/* Clickeable: lleva al detalle del pago, que NO es una
                          lectura pasiva -- al abrirlo el backend reconsulta a
                          Mercado Pago y actualiza la fila (ver `GET /payments/:id`).
                          Sin este enlace no habia forma de llegar ahi desde la
                          interfaz: esa pantalla existia solo como destino del
                          redirect de la pasarela, asi que un pago que quedaba
                          "pendiente" no tenia como resolverse a mano. */}
                      {historial.data.data.map((p) => (
                        <TableRow
                          key={p.id}
                          hover
                          onClick={() => navigate(`/creditos/resultado?pago=${p.id}`)}
                          sx={{ cursor: 'pointer' }}
                        >
                          <TableCell>{fecha(p.created_at)}</TableCell>
                          <TableCell align="right">{credito(p.credits)}</TableCell>
                          <TableCell>
                            <Chip size="small" color={COLOR_ESTADO[p.status]} label={t(`billing.topup.status.${p.status}`)} />
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </>
              )}
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      {toast}
    </Box>
  )
}
