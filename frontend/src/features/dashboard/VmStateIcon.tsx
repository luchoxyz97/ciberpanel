import { Tooltip } from '@mui/material'
import CircleIcon from '@mui/icons-material/Circle'
import CircleOutlinedIcon from '@mui/icons-material/CircleOutlined'
import PauseCircleIcon from '@mui/icons-material/PauseCircleOutlined'
import type { Vm } from '../../api/endpoints'

/**
 * El estado de una VM como icono, que es como lo muestra la consola de Google
 * Cloud: circulo lleno verde = encendida, hueco = apagada, pausa = suspendida.
 *
 * Un chip con texto ocupa el ancho de una columna entera y obliga a leer; el
 * icono se reconoce de un vistazo en una lista larga. El texto no se pierde:
 * queda en el tooltip y en el `aria-label`.
 */
export function VmStateIcon ({ vm }: { vm: Pick<Vm, 'live_state' | 'last_known_state' | 'admin_suspended'> }) {
  if (vm.admin_suspended) {
    return (
      <Tooltip title="Suspendida por un administrador">
        <PauseCircleIcon fontSize="small" sx={{ color: 'error.main' }} aria-label="suspendida" />
      </Tooltip>
    )
  }
  const running = (vm.live_state || vm.last_known_state) === 'running'
  return running
    ? (
      <Tooltip title="Encendida">
        <CircleIcon sx={{ fontSize: 14, color: 'success.main' }} aria-label="encendida" />
      </Tooltip>
      )
    : (
      <Tooltip title="Apagada">
        <CircleOutlinedIcon sx={{ fontSize: 14, color: 'text.disabled' }} aria-label="apagada" />
      </Tooltip>
      )
}
