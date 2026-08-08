import { useQuery } from '@tanstack/react-query'
import { Box, Card, CardContent, Typography, Chip, Stack, Divider } from '@mui/material'
import { useAuthMe } from '../../auth/useAuthMe'
import { billingApi } from '../../api/endpoints'
import { formatBalance, formatDebt } from '../billing/formatBalance'
import { qk } from '../../shared/queryKeys'

/**
 * Los datos salen de `/auth/me` y de `/billing/me`, no del store.
 *
 * Es la misma `queryKey` que monta el `AuthGuard` y la misma que usa el saldo
 * de la barra superior, así que no cuesta ni un pedido extra -- y, sobre todo,
 * no puede haber dos números distintos. Antes esta pantalla mostraba el crédito
 * de la foto del login al lado de un badge que se refresca cada minuto: el
 * mismo saldo, contradiciéndose a sí mismo, a diez centímetros de distancia.
 */
export function ProfilePage () {
  const me = useAuthMe()
  const summary = useQuery({ queryKey: qk.billingMe, queryFn: billingApi.me })

  const user = me.data
  if (!user) return null

  const balance = formatBalance(summary.data?.balance ?? 0)

  return (
    <Box sx={{ maxWidth: 480 }}>
      <Typography variant="h5" gutterBottom>Perfil</Typography>
      <Card variant="outlined">
        <CardContent>
          <Stack spacing={1.5}>
            <Box>
              <Typography variant="caption" color="text.secondary">Nombre</Typography>
              <Typography variant="body1">{user.full_name}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">Email</Typography>
              <Typography variant="body1">{user.email}</Typography>
            </Box>
            <Box>
              <Typography variant="caption" color="text.secondary">Rol</Typography>
              <Box><Chip size="small" label={user.role.name} /></Box>
            </Box>
            <Divider />
            <Box>
              <Typography variant="caption" color="text.secondary">Créditos</Typography>
              {summary.data ? (
                <>
                  <Typography variant="body1">
                    {balance.display}
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 0.75 }}>
                      {summary.data.currency}
                    </Typography>
                  </Typography>
                  {/* Un saldo negativo se muestra como 0.00 con la deuda al
                      lado: ver `formatBalance`. */}
                  {balance.debt !== null && (
                    <Typography variant="caption" color="error">
                      Debés {formatDebt(balance.debt)} — se descuenta de tu próxima recarga.
                    </Typography>
                  )}
                </>
              ) : (
                <Typography variant="body1" color="text.secondary">…</Typography>
              )}
            </Box>
          </Stack>
        </CardContent>
      </Card>
    </Box>
  )
}
