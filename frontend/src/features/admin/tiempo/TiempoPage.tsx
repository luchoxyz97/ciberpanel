import { useState } from 'react'
import { Box, Stack } from '@mui/material'
import { PageHeader } from '../../../shared/PageHeader'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { PaquetesDeTiempo } from './PaquetesDeTiempo'
import { ComoSeCobra } from './ComoSeCobra'
import { useT } from '../../../i18n/t'

/**
 * Tiempo y precios: todo lo que decide cuánto entra.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ ES UNA PANTALLA Y NO UNA PESTAÑA DE AJUSTES
 * ------------------------------------------------------------------------
 *
 * Estaba adentro de «Ajustes → Capacidad», y era el lugar equivocado por dos
 * razones. La primera, práctica: nadie busca el precio de una hora en la
 * pantalla de topes del servidor. La segunda es la que importa: **esto no es
 * configuración del panel, es el negocio.** Cambiar el nombre del panel o el
 * SMTP no se parece en nada a cambiar cuánto sale una hora, y meterlos en la
 * misma pantalla obliga a leer las dos cosas para encontrar una.
 *
 * ------------------------------------------------------------------------
 * LAS TRES TARJETAS VAN JUNTAS, Y ESO SÍ ES ACOPLAMIENTO DEL BUENO
 * ------------------------------------------------------------------------
 *
 * Lo que se vende, lo que se regala y cómo se cobra son la misma decisión
 * mirada desde tres lados: un código de dos horas no se piensa sin saber cuánto
 * sale un paquete de dos horas, y ninguno de los dos importa si la pasarela está
 * apagada. Separarlos en tres pantallas obligaría a ir y volver para calibrar un
 * precio.
 *
 * Lo que NO comparten es estado: cada tarjeta hace su propia consulta y su
 * propia mutación. Lo único que sube hasta acá es el error, porque el cartel es
 * uno solo y tiene que estar arriba de todo.
 */
export function TiempoPage () {
  const t = useT()
  const [error, setError] = useState<string | null>(null)

  return (
    <Box>
      <PageHeader title={t('common.nav.time')} subtitle={t('admin.tabs.timeSubtitle')} />
      <ErrorAlert error={error} onClose={() => setError(null)} />
      <Stack spacing={2} sx={{ maxWidth: 900 }}>
        <PaquetesDeTiempo onError={setError} />
        <ComoSeCobra onError={setError} />
      </Stack>
    </Box>
  )
}
