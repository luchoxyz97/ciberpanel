import { Box, Stack, Typography } from '@mui/material'
import type { SvgIconComponent } from '@mui/icons-material'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import PublicIcon from '@mui/icons-material/PublicOutlined'
import TerminalIcon from '@mui/icons-material/TerminalOutlined'
import TimerIcon from '@mui/icons-material/TimerOutlined'
import RedeemIcon from '@mui/icons-material/RedeemOutlined'
import { useT } from '../../i18n/t'
import { usePanelName } from '../../app/usePanelName'

/**
 * Los motivos para abrir una cuenta, al lado del formulario de registro.
 *
 * El alta era un formulario pelado: cuatro campos y un botón, sin decir en
 * ningún lado qué se gana del otro lado. Esto es lo que hace cualquier nube
 * grande en su pantalla de registro, y por el mismo motivo — quien llega acá
 * todavía está decidiendo.
 *
 * Va SOLO en el registro. El login no lo lleva: ahí ya se decidió.
 *
 * ------------------------------------------------------------------------
 * DOS REGLAS QUE NO SON NEGOCIABLES ACÁ
 * ------------------------------------------------------------------------
 *
 * 1. **Nada de colores literales.** El panel tiene siete temas (uno claro y seis
 *    oscuros) y esta pantalla se ve en todos. Cualquier `#hex` se ve bien en el
 *    que se probó y mal en los otros seis. Todo sale de la paleta: `primary`,
 *    `text.secondary`, `divider`.
 *
 * 2. **El nombre del panel sale de `usePanelName()`.** Está en la base y se
 *    edita desde Ajustes; escribirlo a mano acá haría que esta pantalla sea la
 *    única que no se entera cuando cambia.
 */

const BENEFICIOS: Array<{ icon: SvgIconComponent, k: string }> = [
  { icon: DnsIcon, k: 'kvm' },
  { icon: PublicIcon, k: 'ip' },
  { icon: TerminalIcon, k: 'console' },
  { icon: TimerIcon, k: 'billing' },
  { icon: RedeemIcon, k: 'promo' }
]

export function BeneficiosPanel () {
  const t = useT()
  const panelName = usePanelName()

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h6" gutterBottom>
          {t('auth.benefits.title', { panel: panelName })}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t('auth.benefits.subtitle')}
        </Typography>
      </Box>

      <Stack spacing={2.5}>
        {BENEFICIOS.map(({ icon: Icono, k }) => (
          <Stack key={k} direction="row" spacing={1.5} alignItems="flex-start">
            {/* `mt: 0.25` alinea el ícono con la primera línea del texto y no con
                el centro del bloque, que con dos líneas queda desfasado. */}
            <Icono color="primary" fontSize="small" sx={{ mt: 0.25, flexShrink: 0 }} />
            <Box>
              <Typography variant="body2" fontWeight={500}>{t(`auth.benefits.${k}.label`)}</Typography>
              <Typography variant="caption" color="text.secondary">{t(`auth.benefits.${k}.hint`)}</Typography>
            </Box>
          </Stack>
        ))}
      </Stack>
    </Stack>
  )
}
