import { useState } from 'react'
import { Box, Stack } from '@mui/material'
import { PageHeader } from '../../../shared/PageHeader'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { CapacidadDelHost } from './CapacidadDelHost'
import { PresupuestoDeClases } from './PresupuestoDeClases'
import { useT } from '../../../i18n/t'

/**
 * Capacidad: cuánto hierro hay, y cuánto le toca a cada clase.
 *
 * Las dos tarjetas contestan la misma pregunta desde los dos lados, y mirar una
 * sin la otra no sirve para decidir nada: un tope de 22 sesiones pagas no
 * significa nada si no se sabe que el host da para 35. Por eso van juntas, y por
 * eso el reparto por clase **no** quedó con los precios: se calibra contra el
 * hierro que hay, no contra lo que se cobra.
 *
 * De acá sale, además, el largo de cada cola — que no se configura en ningún
 * lado porque es el resultado de este reparto y de la demanda.
 */
export function CapacidadPage () {
  const t = useT()
  const [error, setError] = useState<string | null>(null)

  return (
    <Box>
      <PageHeader title={t('common.nav.capacity')} subtitle={t('admin.tabs.capacitySubtitle')} />
      <ErrorAlert error={error} onClose={() => setError(null)} />
      <Stack spacing={2} sx={{ maxWidth: 900 }}>
        <CapacidadDelHost onError={setError} />
        <PresupuestoDeClases onError={setError} />
      </Stack>
    </Box>
  )
}
