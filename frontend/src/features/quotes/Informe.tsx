import {
  Alert, AlertTitle, Box, Divider, Stack, Table, TableBody, TableCell, TableRow, Typography
} from '@mui/material'

import { useT } from '../../i18n/t'
import { PERIODOS, type Periodo } from '../../shared/constants'
import { useFormato } from '../../i18n/format'
import type { QuoteReport } from '../../api/endpoints'

/**
 * El desglose de un presupuesto.
 *
 * El mismo componente en el simulador (columna derecha, pegajosa) y en el
 * detalle de uno guardado. Duplicarlo en dos archivos casi iguales garantizaría
 * que el papel y la pantalla terminen diciendo cosas distintas.
 *
 * Todos los rótulos llegan como CLAVE de traducción y se resuelven acá, igual
 * que en el PDF: el backend nunca manda texto ya armado.
 */
export function Informe ({ report, compacto = false }: { report: QuoteReport, compacto?: boolean }) {
  const t = useT()
  const { credito, conMoneda } = useFormato()
  const moneda = report.credits.currency
  const posicion = report.credits.currency_position
  /** Un importe con su etiqueta, del lado que dicen los ajustes. */
  const importe = (n: number) => conMoneda(n, moneda, posicion)
  const alcanza = (item: QuoteReport['items'][number]) =>
    item.links.out.filter((l) => l.relation === 'vpn_reaches_vm')
  const alcanzada = (item: QuoteReport['items'][number]) =>
    item.links.in.filter((l) => l.relation === 'vpn_reaches_vm')

  if (!report.items.length) {
    return <Typography variant="body2" color="text.secondary">{t('quotes.report.empty')}</Typography>
  }

  return (
    <Stack spacing={1.5}>
      <Table size="small">
        <TableBody>
          {report.items.map((item) => (
            <TableRow key={item.ref} sx={{ '& td': { borderBottom: '1px solid', borderColor: 'divider', verticalAlign: 'top' } }}>
              <TableCell sx={{ px: 0 }}>
                <Typography variant="body2" fontWeight={500}>
                  {item.quantity > 1 && `${item.quantity}× `}
                  {item.label}
                  {item.describe && ` — ${t(item.describe.titleKey, item.describe.vars)}`}
                </Typography>
                {item.describe && (
                  <Typography variant="caption" color="text.secondary" display="block">
                    {t(item.describe.subtitleKey, {
                      ...item.describe.vars,
                      // `network` viene como clave y hay que traducirla aparte:
                      // es una variable que a su vez es texto del panel.
                      network: item.describe.vars.network ? t(String(item.describe.vars.network)) : ''
                    })}
                  </Typography>
                )}

                {/* El desglose importa: la IP pública cuesta casi como un plan
                    chico, y sin verla separada parece que el plan subió. */}
                {item.lines.length > 1 && item.lines.map((l) => (
                  <Box key={l.key} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
                    <Typography variant="caption" color="text.secondary">· {t(l.labelKey, l.vars)}</Typography>
                    <Typography variant="caption" color="text.secondary">{credito(l.period_total)}</Typography>
                  </Box>
                ))}

                {alcanza(item).length > 0 && (
                  <Typography variant="caption" color="primary.main" display="block">
                    {t('quotes.report.reaches', { machines: alcanza(item).map((l) => l.label).join(', ') })}
                  </Typography>
                )}
                {alcanzada(item).length > 0 && (
                  <Typography variant="caption" color="primary.main" display="block">
                    {t('quotes.report.reachedBy', { networks: alcanzada(item).map((l) => l.label).join(', ') })}
                  </Typography>
                )}

                {item.problems.map((p, i) => (
                  <Typography key={i} variant="caption" color="error.main" display="block">
                    {t(p.key, p.vars)}
                  </Typography>
                ))}
              </TableCell>
              <TableCell align="right" sx={{ px: 0, whiteSpace: 'nowrap' }}>
                <Typography variant="body2" fontWeight={500}>{credito(item.period_total)}</Typography>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Box>
        <Box sx={{ display: 'flex', justifyContent: 'space-between' }}>
          <Typography variant="caption" color="text.secondary">{t('quotes.report.perHour')}</Typography>
          <Typography variant="caption" color="text.secondary">{importe(report.totals.hourly)}</Typography>
        </Box>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', mt: 0.5 }}>
          <Typography variant="subtitle2">
            {t('quotes.report.total', {
              count: report.period.count,
              unit: t(`common.period.${report.period.unit}`, { count: report.period.count })
            })}
          </Typography>
          <Typography variant="h6">{importe(report.totals.period_total)}</Typography>
        </Box>
      </Box>

      <Alert severity={report.credits.required > 0 ? 'warning' : 'success'}>
        <AlertTitle sx={{ mb: 0.5 }}>
          {report.credits.required > 0
            ? `${t('quotes.report.required')}: ${importe(report.credits.required)}`
            : t('quotes.report.enough')}
        </AlertTitle>
        <Typography variant="caption" display="block">
          {t('quotes.report.balance', { balance: importe(report.credits.balance) })}
        </Typography>
        {/* La cifra honesta: quien ya tiene tres VMs andando no puede destinar
            todo su saldo a esta canasta. Va como nota y no en lugar del número
            grande, porque lo que el usuario pidió cotizar es la canasta. */}
        {report.credits.hourly_burn_actual > 0 && report.credits.required_with_current_burn > report.credits.required && (
          <Typography variant="caption" display="block">
            {t('quotes.report.withCurrentBurn', {
              amount: importe(report.credits.required_with_current_burn)
            })}
          </Typography>
        )}
      </Alert>

      {report.warnings.map((w, i) => (
        <Alert key={i} severity="info" variant="outlined">{t(w.key, w.vars)}</Alert>
      ))}

      {!compacto && (
        <Box>
          <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
            {t('quotes.report.equivalences')}
          </Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1.5 }}>
            {PERIODOS.map((u: Periodo) => (
              <Box key={u} sx={{ minWidth: 74 }}>
                <Typography variant="caption" color="text.secondary" display="block">
                  {t(`common.period.${u}`, { count: 1 })}
                </Typography>
                <Typography variant="body2" fontWeight={500}>{credito(report.totals.equivalencias[u])}</Typography>
              </Box>
            ))}
          </Box>
        </Box>
      )}

      <Divider />
      <Typography variant="caption" color="text.secondary">{t('quotes.report.notReserved')}</Typography>
    </Stack>
  )
}
