import { Tooltip } from '@mui/material'
import CircleIcon from '@mui/icons-material/Circle'
import CircleOutlinedIcon from '@mui/icons-material/CircleOutlined'
import { useT } from '../../i18n/t'
import type { Vm } from '../../api/endpoints'

/**
 * El estado de una VM como icono, que es como lo muestra la consola de Google
 * Círculo lleno verde = encendida, hueco = apagada.
 *
 * Un chip con texto ocupa el ancho de una columna entera y obliga a leer; el
 * icono se reconoce de un vistazo en una lista larga. El texto no se pierde:
 * queda en el tooltip y en el `aria-label`.
 */
export function VmStateIcon ({ vm }: { vm: Pick<Vm, 'live_state' | 'last_known_state'> }) {
  const t = useT()
  const running = (vm.live_state || vm.last_known_state) === 'running'
  return running
    ? (
      <Tooltip title={t('vms.state.running')}>
        <CircleIcon sx={{ fontSize: 14, color: 'success.main' }} aria-label={t('vms.state.runningShort')} />
      </Tooltip>
      )
    : (
      <Tooltip title={t('vms.state.off')}>
        <CircleOutlinedIcon sx={{ fontSize: 14, color: 'text.disabled' }} aria-label={t('vms.state.offShort')} />
      </Tooltip>
      )
}
