import { useNavigate } from 'react-router-dom'
import { Alert, AlertTitle, Button } from '@mui/material'
import CalculateIcon from '@mui/icons-material/CalculateOutlined'

import { useT } from '../i18n/t'
import { useAuthStore } from '../auth/store'

/**
 * «¿No sabés cuánto vas a gastar?» — el puente hacia el simulador desde las dos
 * pantallas donde aparece la pregunta.
 *
 * Vive en `shared/` y no en `features/quotes/` a propósito: el asistente de alta
 * de VM lo importa, y un componente que viviera en la carpeta del simulador
 * arrastraría ese trozo entero al arranque del alta. Es exactamente el problema
 * que documenta `App.tsx` sobre exportar helpers desde archivos de página, y ya
 * pasó dos veces en este panel.
 *
 * Se esconde solo si el usuario no puede cotizar: ofrecer un camino que termina
 * en un 403 es peor que no ofrecerlo.
 */
export function CtaPresupuesto ({ contexto, sx }: {
  contexto: 'vm' | 'vpn'
  sx?: object
}) {
  const t = useT()
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)

  if (!hasPermission('quotes.create')) return null

  return (
    <Alert
      severity="info"
      icon={<CalculateIcon />}
      sx={sx}
      action={
        <Button size="small" onClick={() => navigate('/presupuestos/nuevo')}>
          {t('quotes.cta.action')}
        </Button>
      }
    >
      <AlertTitle sx={{ mb: 0.25 }}>{t('quotes.cta.title')}</AlertTitle>
      {t(contexto === 'vpn' ? 'quotes.cta.vpnBody' : 'quotes.cta.vmBody')}
    </Alert>
  )
}
