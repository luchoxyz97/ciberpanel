import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Box, Stack, Tooltip, Typography, alpha } from '@mui/material'
import PaymentsIcon from '@mui/icons-material/PaymentsOutlined'
import { billingApi } from '../../api/endpoints'
import { formatBalance } from './formatBalance'
import { describeRunway } from './runway'
import { qk } from '../../shared/queryKeys'
import { envolverMoneda, useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'

/**
 * Saldo en la barra superior.
 *
 * Se refresca solo cada minuto porque el saldo baja **solo**, sin que el
 * usuario toque nada: si solo se actualizara al navegar, el número de la barra
 * sería el de cuando abrió la pestaña, que es justo cuando importa que no lo
 * sea. Un minuto es exactamente la cadencia del ciclo de cobro, así que no tiene
 * sentido preguntar más seguido.
 *
 * Cuando hay deuda el óvalo se pone rojo y muestra LO QUE SE DEBE, sin signo
 * menos. Ver la nota de `importe`, más abajo.
 */
export function CreditsBadge () {
  const t = useT()
  const navigate = useNavigate()
  const { credito } = useFormato()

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

  // En rojo se muestra LO QUE SE DEBE, no el saldo.
  //
  // Antes acá iba `display` —o sea `0,00`, porque el saldo negativo se muestra
  // en cero— y la deuda vivía solo en el tooltip. El resultado era que deber
  // plata se veía igual que no tener nada, y el único aviso era un punto de
  // 7 px: había que pasar el mouse por encima para enterarse. Ahora el óvalo
  // entero se pone rojo y el número que muestra es la deuda.
  //
  // Sin signo menos a propósito: el color ya dice que es deuda, y un `-` delante
  // de un número que encima está en rojo se lee como un error de la pantalla más
  // que como un importe.
  const importe = envolverMoneda(credito(critical ? debt : display), currency, posicion)

  // El importe llega ya compuesto con su etiqueta: el texto del catálogo tiene
  // un solo hueco justamente para que la moneda pueda ir de cualquiera de los
  // dos lados sin depender de cómo esté escrita la frase.
  const tooltip = critical
    ? t('billing.debtTooltip', { amount: importe })
    : runway === null
      ? t('billing.balanceNoBurn', { balance: importe })
      : t('billing.balanceRunway', { balance: importe, runway: describeRunway(runway) })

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
          // El óvalo entero es el aviso cuando hay deuda: relleno sólido y no el
          // blanco translúcido de siempre, para que se despegue de la barra en
          // vez de ser un matiz más.
          bgcolor: (t) => (critical ? t.palette.error.main : alpha(t.palette.common.white, 0.18)),
          color: (t) => (critical ? t.palette.error.contrastText : 'inherit'),
          '&:hover': {
            bgcolor: (t) => (critical ? t.palette.error.dark : alpha(t.palette.common.white, 0.28))
          }
        }}
      >
        <PaymentsIcon sx={{ fontSize: 18 }} />
        <Stack direction="row" alignItems="baseline" spacing={0.5}>
          <Typography variant="body2" sx={{ fontWeight: critical ? 700 : 500, lineHeight: 1 }}>
            {importe}
          </Typography>
          {/* El punto queda solo para el ámbar. En rojo sobra: el óvalo entero ya
              está gritando, y un punto rojo sobre fondo rojo no se ve. */}
          {low && (
            <Box sx={{
              width: 7, height: 7, borderRadius: '50%',
              bgcolor: 'warning.light',
              alignSelf: 'center'
            }} />
          )}
        </Stack>
      </Box>
    </Tooltip>
  )
}
