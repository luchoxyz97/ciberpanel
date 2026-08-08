import { type ReactNode } from 'react'
import { Box, Card, CardContent, Typography } from '@mui/material'

/**
 * La tarjeta que reemplaza a una lista vacía: en vez de una grilla con los
 * encabezados y nada abajo, se explica para qué sirve la sección y se ofrece el
 * botón para empezar.
 *
 * Todo es opcional menos el título, así que sirve tanto para el caso completo
 * —icono, explicación y botón— como para la variante desnuda.
 *
 * El `action` llega ya resuelto: quién puede crear algo lo decide cada pantalla
 * con sus permisos, no este componente.
 */
export function EmptyState ({ icon, title, children, action }: {
  icon?: ReactNode
  title: string
  children?: ReactNode
  action?: ReactNode
}) {
  return (
    <Card variant="outlined">
      <CardContent sx={{ textAlign: 'center', py: 6 }}>
        {icon && (
          <Box sx={{ color: 'text.disabled', mb: 1, '& > svg': { fontSize: 48 } }}>
            {icon}
          </Box>
        )}
        <Typography variant="h6" gutterBottom>{title}</Typography>
        {children && (
          <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 520, mx: 'auto' }}>
            {children}
          </Typography>
        )}
        {action && <Box sx={{ mt: 3 }}>{action}</Box>}
      </CardContent>
    </Card>
  )
}
