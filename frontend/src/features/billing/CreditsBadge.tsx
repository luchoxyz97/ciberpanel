import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Box, Stack, Tooltip, Typography, alpha } from '@mui/material'
import PaymentsIcon from '@mui/icons-material/PaymentsOutlined'
import { billingApi } from '../../api/endpoints'
import { formatBalance, formatDebt } from './formatBalance'
import { describeRunway } from './runway'
import { qk } from '../../shared/queryKeys'
import { envolverMoneda } from '../../i18n/format'
import { useT } from '../../i18n/t'

/**
 * Saldo en la barra superior.
 *
 * Se refresca solo cada minuto porque el saldo baja **solo**, sin que el
 * usuario toque nada: si solo se actualizara al navegar, el número de la barra
 * sería el de cuando abrió la pestaña, que es justo cuando importa que no lo
 * sea. Un minuto alcanza — el ciclo de cobro corre cada cinco.
 */
export function CreditsBadge () {
  const t = useT()
  const navigate = useNavigate()

  const summary = useQuery({
    queryKey: qk.billingMe,
    queryFn: billingApi.me,
    refetchInterval: 60_000,
    // Al volver a la pestaña, lo primero que se quiere ver es el saldo de
    // ahora, no el de hace media hora.
    refetchOnWindowFocus: true,
    // Justo por debajo del intervalo. Sin esto, cada vuelta a la pestaña pedía
    // el saldo ENCIMA del sondeo de 60 s, aunque acabara de llegar: volver
    // cien veces por hora eran cien pedidos de más a un número que no se movió.
    staleTime: 55_000
  })

  if (!summary.data) return null

  const { balance, currency, currency_position: posicion, runway_hours: runway } = summary.data
  const { display, debt } = formatBalance(balance)

  // Rojo si hay deuda; ámbar con menos de dos días de autonomía. Sin consumo
  // (`null`) no hay nada que advertir por más bajo que esté el saldo.
  const critical = debt !== null
  const low = !critical && runway !== null && runway < 48

  // El importe llega ya compuesto con su etiqueta: el texto del catálogo tiene
  // un solo hueco justamente para que la moneda pueda ir de cualquiera de los
  // dos lados sin depender de cómo esté escrita la frase.
  const tooltip = critical
    ? t('billing.debtTooltip', { amount: envolverMoneda(formatDebt(debt), currency, posicion) })
    : runway === null
      ? t('billing.balanceNoBurn', { balance: envolverMoneda(display, currency, posicion) })
      : t('billing.balanceRunway', { balance: envolverMoneda(display, currency, posicion), runway: describeRunway(runway) })

  return (
    <Tooltip title={tooltip}>
      <Box
        onClick={() => navigate('/')}
        sx={{
          display: { xs: 'none', sm: 'flex' },
          alignItems: 'center',
          gap: 0.75,
          px: 1.25,
          height: 32,
          borderRadius: 4,
          cursor: 'pointer',
          flexShrink: 0,
          bgcolor: (t) => alpha(t.palette.common.white, 0.18),
          '&:hover': { bgcolor: (t) => alpha(t.palette.common.white, 0.28) }
        }}
      >
        <PaymentsIcon sx={{ fontSize: 18 }} />
        <Stack direction="row" alignItems="baseline" spacing={0.5}>
          <Typography variant="body2" sx={{ fontWeight: 500, lineHeight: 1 }}>
            {display}
          </Typography>
          {/* Un punto de color en vez de otro número: la barra ya tiene
              suficiente, y lo único que hace falta comunicar de un vistazo es
              "mirá esto". El detalle está en el tooltip y en el panel. */}
          {(critical || low) && (
            <Box sx={{
              width: 7, height: 7, borderRadius: '50%',
              bgcolor: critical ? 'error.light' : 'warning.light',
              alignSelf: 'center'
            }} />
          )}
        </Stack>
      </Box>
    </Tooltip>
  )
}
