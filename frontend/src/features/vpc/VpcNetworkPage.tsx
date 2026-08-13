import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog,
  DialogActions, DialogContent, DialogTitle, FormControlLabel, Stack, Switch,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, Typography
} from '@mui/material'
import ArrowBackIcon from '@mui/icons-material/ArrowBackOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import EditIcon from '@mui/icons-material/EditOutlined'
import { vpcApi } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { SelectorDeMaquinas } from '../../shared/SelectorDeMaquinas'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useToast } from '../../shared/useToast'

/**
 * Una red interna: su nombre, su interruptor y las máquinas que la integran.
 *
 * Mucho más corta que su prima de VPN porque no hay integrantes, ni claves, ni
 * `.conf`, ni QR, ni handshake que consultar. Una red interna es un nombre y una
 * lista de máquinas: todo lo demás lo hace el firewall.
 *
 * `vm_ids` REEMPLAZA la lista entera, así que el selector arranca sembrado con
 * lo que hay y se manda completo. Mandar un subconjunto sin querer separa
 * máquinas que estaban juntas.
 */
export function VpcNetworkPage () {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { id: idParam } = useParams()
  const id = Number(idParam)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('vpc.manage.own') || hasPermission('vpc.manage.all')

  const [editando, setEditando] = useState(false)
  const [maquinas, setMaquinas] = useState<number[]>([])
  const [renombrando, setRenombrando] = useState(false)
  const [nombre, setNombre] = useState('')
  const [borrar, setBorrar] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({
    queryKey: qk.vpcNetwork(id),
    queryFn: () => vpcApi.getNetwork(id),
    enabled: Number.isFinite(id)
  })

  const red = query.data

  // El selector arranca con lo que la red ya tiene: es una lista de reemplazo,
  // no un incremento.
  useEffect(() => {
    if (red?.vms) setMaquinas(red.vms.map((v) => v.id))
    if (red?.name) setNombre(red.name)
  }, [red])

  const guardar = useMutation({
    mutationFn: (body: { name?: string, enabled?: boolean, vm_ids?: number[] }) =>
      vpcApi.updateNetwork(id, body),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.vpcNetwork(id) })
      qc.invalidateQueries({ queryKey: qk.vpcNetworks })
      setEditando(false)
      setRenombrando(false)
      setToast(t('vpc.toast.saved'))
    },
    onError: (e) => setError(errorMessage(e))
  })

  const eliminar = useMutation({
    mutationFn: () => vpcApi.removeNetwork(id),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.vpcNetworks })
      navigate('/redes-internas')
    },
    onError: (e) => { setError(errorMessage(e)); setBorrar(false) }
  })

  if (query.isLoading) {
    return <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress /></Box>
  }
  if (query.isError) return <ErrorAlert error={errorMessage(query.error)} />
  if (!red) return null

  const vms = red.vms || []

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/redes-internas')} sx={{ mb: 1 }}>
        {t('vpc.back')}
      </Button>

      <PageHeader title={red.name} subtitle={t('vpc.detailSubtitle')}>
        {canManage && (
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            <Button startIcon={<EditIcon />} onClick={() => setRenombrando(true)}>{t('vpc.rename')}</Button>
            <Button color="error" startIcon={<DeleteIcon />} onClick={() => setBorrar(true)}>
              {t('common.actions.delete')}
            </Button>
          </Stack>
        )}
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {/* Los dos estados en los que la red existe y no hace nada. Se dicen acá
          porque desde afuera se ven exactamente igual que una que funciona: la
          máquina no responde y no hay ningún error en ninguna parte. */}
      {!red.enabled && <Alert severity="warning" sx={{ mb: 2 }}>{t('vpc.disabledNotice')}</Alert>}
      {red.enabled && vms.length < 2 && <Alert severity="warning" sx={{ mb: 2 }}>{t('vpc.needsTwoNotice')}</Alert>}

      <Card variant="outlined" sx={{ mb: 2 }}>
        <CardContent>
          <FormControlLabel
            control={
              <Switch
                checked={red.enabled}
                disabled={!canManage || guardar.isPending}
                onChange={(e) => guardar.mutate({ enabled: e.target.checked })}
              />
            }
            label={t('vpc.enabled')}
          />
          <Typography variant="body2" color="text.secondary">{t('vpc.enabledHint')}</Typography>
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }} flexWrap="wrap" useFlexGap>
            <Typography variant="subtitle1">{t('vpc.members')}</Typography>
            {canManage && (
              <Button size="small" onClick={() => { setError(null); setEditando(true) }}>
                {t('vpc.editMembers')}
              </Button>
            )}
          </Stack>

          {vms.length === 0
            ? <Typography variant="body2" color="text.secondary">{t('vpc.noMembers')}</Typography>
            : (
              // Scroll propio: en un teléfono, dos columnas con una IP
              // monoespaciada ya desbordan.
              <Box sx={{ overflowX: 'auto' }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>{t('vpc.colVm')}</TableCell>
                      <TableCell>{t('vpc.colAddress')}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {vms.map((vm) => (
                      <TableRow key={vm.id} hover sx={{ cursor: 'pointer' }} onClick={() => navigate(`/vms/${vm.id}`)}>
                        <TableCell>{vm.name}</TableCell>
                        <TableCell sx={{ fontFamily: 'monospace' }}>
                          {vm.private_ip || <Chip size="small" label={t('vpc.noAddress')} />}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
              )}
        </CardContent>
      </Card>

      <Dialog open={editando} onClose={() => setEditando(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('vpc.editMembers')}</DialogTitle>
        <DialogContent>
          <SelectorDeMaquinas
            seleccionadas={maquinas}
            onChange={setMaquinas}
            ownerUserId={red.owner_user_id}
            soloConRedPrivada
            helpKey="vpc.selector.help"
            emptyKey="vpc.selector.noVms"
            noneCheckedKey="vpc.selector.noneChecked"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditando(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={guardar.isPending} onClick={() => guardar.mutate({ vm_ids: maquinas })}>
            {t('common.actions.save')}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={renombrando} onClose={() => setRenombrando(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t('vpc.rename')}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus fullWidth label={t('vpc.name')} value={nombre} sx={{ mt: 1 }}
            onChange={(e) => setNombre(e.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenombrando(false)}>{t('common.actions.cancel')}</Button>
          <Button
            variant="contained"
            disabled={!nombre.trim() || guardar.isPending}
            onClick={() => guardar.mutate({ name: nombre.trim() })}
          >
            {t('common.actions.save')}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={borrar}
        title={t('vpc.deleteTitle')}
        message={t('vpc.deleteConfirm', { name: red.name, count: vms.length })}
        confirmLabel={t('common.actions.delete')}
        loading={eliminar.isPending}
        onClose={() => setBorrar(false)}
        onConfirm={() => eliminar.mutate()}
      />

      {toast}
    </Box>
  )
}
