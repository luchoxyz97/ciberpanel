import { useQuery } from '@tanstack/react-query'
import {
  Alert, Box, Checkbox, CircularProgress, List, ListItemButton, ListItemIcon,
  ListItemText, Typography
} from '@mui/material'
import { vmsApi } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'

/**
 * A qué máquinas llega una red.
 *
 * El permiso es de la RED, no del integrante: se elige una vez y todos sus
 * integrantes heredan. Con 14 integrantes por red, la alternativa serían 14
 * listas que mantener para decir lo mismo.
 *
 * Solo se ofrecen las VMs del dueño de la red — el backend rechaza cualquier
 * otra, así que ofrecerlas sería ofrecer un error.
 */
export function SelectorDeMaquinas ({ seleccionadas, onChange, ownerUserId }: {
  seleccionadas: number[]
  onChange: (ids: number[]) => void
  /** Dueño de la red. Solo hace falta cuando un admin edita una red ajena. */
  ownerUserId?: number
}) {
  const usuarioId = useAuthStore((s) => s.user?.id)
  const dueno = ownerUserId ?? usuarioId

  const query = useQuery({
    queryKey: [...qk.vms, 'de', dueno],
    queryFn: () => vmsApi.list({ owner_id: dueno, limit: 100 }),
    enabled: Boolean(dueno)
  })

  const vms = query.data?.data ?? []

  function alternar (id: number) {
    onChange(seleccionadas.includes(id)
      ? seleccionadas.filter((x) => x !== id)
      : [...seleccionadas, id])
  }

  if (query.isLoading) {
    return <Box sx={{ display: 'flex', justifyContent: 'center', py: 3 }}><CircularProgress size={24} /></Box>
  }
  if (query.isError) return <ErrorAlert error={errorMessage(query.error)} />

  if (vms.length === 0) {
    return (
      <Alert severity="info">
        Todavía no tenés máquinas virtuales. Podés crear la red igual y elegirlas más adelante:
        hasta entonces no va a dar acceso a nada.
      </Alert>
    )
  }

  return (
    <Box>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
        Los integrantes de esta red van a llegar solo a las máquinas que marques.
      </Typography>
      <List
        dense
        disablePadding
        sx={{ maxHeight: 260, overflowY: 'auto', border: 1, borderColor: 'divider', borderRadius: 1 }}
      >
        {vms.map((vm) => (
          <ListItemButton key={vm.id} onClick={() => alternar(vm.id)} dense>
            <ListItemIcon sx={{ minWidth: 40 }}>
              <Checkbox edge="start" size="small" checked={seleccionadas.includes(vm.id)} tabIndex={-1} disableRipple />
            </ListItemIcon>
            <ListItemText
              primary={vm.name}
              secondary={vm.network.effective_ip || 'sin dirección asignada'}
              slotProps={{ secondary: { sx: { fontFamily: 'monospace', fontSize: 12 } } }}
            />
          </ListItemButton>
        ))}
      </List>
      {seleccionadas.length === 0 && (
        <Typography variant="caption" color="warning.main" sx={{ mt: 1, display: 'block' }}>
          Sin ninguna marcada, la red no da acceso a nada.
        </Typography>
      )}
    </Box>
  )
}
