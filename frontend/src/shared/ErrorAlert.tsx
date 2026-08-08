import { Alert } from '@mui/material'

/**
 * El cartel de error de una pantalla, descartable.
 *
 * Estaba escrito ocho veces igual. No se renderiza nada si no hay error, así
 * que el sitio de uso queda en una línea: `<ErrorAlert error={error} onClose=…>`
 * en vez del `{error && <Alert …>}` con sus props repetidas.
 */
export function ErrorAlert ({ error, onClose }: { error: string | null, onClose?: () => void }) {
  if (!error) return null
  return <Alert severity="error" sx={{ mb: 2 }} onClose={onClose}>{error}</Alert>
}
