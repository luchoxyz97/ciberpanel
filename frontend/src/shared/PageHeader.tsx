import { type ReactNode } from 'react'
import { Box, Stack, Typography } from '@mui/material'

/**
 * El encabezado de una pantalla: título (con bajada opcional) a la izquierda,
 * acciones a la derecha.
 *
 * Seis pantallas repetían el mismo `<Stack>` con sus seis props de responsive,
 * y las que además llevaban bajada repetían encima el `<Box>` de adentro.
 * Copiado, cada una podía desviarse un poco, y algunas ya lo hacían.
 *
 * En pantalla angosta las acciones bajan debajo del título en vez de apretarlo.
 */
export function PageHeader ({ title, subtitle, children }: {
  title: string
  subtitle?: ReactNode
  children?: ReactNode
}) {
  return (
    <Stack
      direction={{ xs: 'column', sm: 'row' }}
      justifyContent="space-between"
      alignItems={{ sm: 'center' }}
      spacing={2}
      sx={{ mb: 2 }}
    >
      <Box>
        <Typography variant="h5">{title}</Typography>
        {subtitle && <Typography variant="body2" color="text.secondary">{subtitle}</Typography>}
      </Box>
      {children}
    </Stack>
  )
}
