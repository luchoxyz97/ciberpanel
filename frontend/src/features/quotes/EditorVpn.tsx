import { Alert, Box, Chip, Stack, Typography } from '@mui/material'

import { porPeriodo } from '../../shared/tarifas'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'
import type { EditorProps } from './cotizables'

/**
 * El formulario de una red VPN. No tiene campos: una red no se configura, se
 * decide a qué máquinas llega — y eso se elige desde CADA máquina, que es donde
 * el usuario está mirando el problema («esta máquina es privada, ¿quién entra?»).
 *
 * Lo que sí hace falta decir acá es lo que más va a sorprender de la factura:
 * la red se cobra una sola vez, alcance a las máquinas que alcance. Sin esa
 * aclaración, ver una sola línea de red para cinco máquinas parece un error de
 * cálculo.
 */
export function EditorVpn ({ item, catalog, items, enlazados, unidad }: EditorProps) {
  const t = useT()
  const { conMoneda } = useFormato()
  // El precio en la unidad que el presupuesto eligió arriba, no en meses.
  const enUnidad = (hourly: number) => conMoneda(
    porPeriodo(hourly, unidad, 1), catalog.settings.currency, catalog.settings.currency_position)
  const alcanza = items.filter((i) => enlazados.includes(i.ref))

  return (
    <Stack spacing={1.5}>
      <Typography variant="body2" color="text.secondary">{t('quotes.vpn.help')}</Typography>

      {alcanza.length > 0
        ? (
          <Typography variant="body2">
            {t('quotes.report.reaches', { machines: alcanza.map((i) => i.label || i.ref).join(', ') })}
          </Typography>
          )
        : (
          <Alert severity="info" variant="outlined">
            {t('quotes.warning.vpnReachesNothing', { label: item.label || item.ref })}
          </Alert>
          )}

      <Box>
        <Chip
          size="small"
          label={`${enUnidad(catalog.settings.price_per_vpn_network_hour)} ${t(`common.period.per.${unidad}`)}`}
        />
      </Box>
    </Stack>
  )
}
