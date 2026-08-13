import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Stack, Chip, TextField, MenuItem, Button, Dialog, DialogTitle,
  DialogContent, DialogActions, Alert, IconButton, Tooltip, Grid2 as Grid, Card, CardContent
} from '@mui/material'
import { DataGrid, type GridColDef } from '@mui/x-data-grid'
import AddIcon from '@mui/icons-material/Add'
import EditIcon from '@mui/icons-material/EditOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import { ipPoolApi, type IpPoolEntry } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { DedicatedIpCard } from './DedicatedIpCard'
import { errorMessage } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { PageHeader } from '../../../shared/PageHeader'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'
import { Trans } from '../../../i18n/Trans'

const STATUS_LABEL: Record<string, string> = { free: 'libre', assigned: 'asignada', reserved: 'reservada' }
const STATUS_COLOR: Record<string, 'success' | 'info' | 'warning'> = {
  free: 'success', assigned: 'info', reserved: 'warning'
}

export function IpPoolPage () {
  const t = useT()
  const qc = useQueryClient()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canWrite = hasPermission('ippool.write')
  // Exclusivo de superadmin: apagar la oferta le cambia el producto a todos los
  // clientes a la vez, y migrar a NAT les cambia la IP.
  const canManagePublicIp = hasPermission('network.public_ip.manage')

  const [filter, setFilter] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ ip_address: '', prefix_len: '32', gateway: '', mtu: '1400', status: 'free', notes: '' })
  const [editing, setEditing] = useState<IpPoolEntry | null>(null)
  const [editForm, setEditForm] = useState({ gateway: '', mtu: '', status: 'free', notes: '' })
  const [toDelete, setToDelete] = useState<IpPoolEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  /**
   * El aviso de persistencia que devuelve el alta. Va a estado y no a un toast:
   * son dos líneas que hay que copiar a `wg0.conf`, así que tiene que quedarse
   * en pantalla hasta que quien las copió lo cierre.
   */
  const [aviso, setAviso] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({ queryKey: qk.ipPool(filter), queryFn: () => ipPoolApi.list(filter || undefined) })
  const invalidate = () => qc.invalidateQueries({ queryKey: qk.ipPoolAll })
  const onError = (e: unknown) => setError(errorMessage(e))

  const createMutation = useMutation({
    mutationFn: () => ipPoolApi.create({
      ip_address: createForm.ip_address,
      prefix_len: Number(createForm.prefix_len),
      gateway: createForm.gateway || undefined,
      mtu: createForm.mtu ? Number(createForm.mtu) : undefined,
      status: createForm.status,
      notes: createForm.notes || undefined
    }),
    onSuccess: (creada) => {
      invalidate(); setCreateOpen(false)
      setCreateForm({ ip_address: '', prefix_len: '32', gateway: '', mtu: '1400', status: 'free', notes: '' })
      setToast(t('ippool.toast.added'))
      setAviso(creada.warning || null)
    },
    onError
  })
  const updateMutation = useMutation({
    mutationFn: () => ipPoolApi.update(editing!.id, {
      gateway: editForm.gateway || undefined,
      mtu: editForm.mtu ? Number(editForm.mtu) : undefined,
      // Una IP asignada a una VM no se puede reetiquetar a mano: la libera el
      // borrado de la VM. El backend solo acepta free/reserved.
      status: editing!.status === 'assigned' ? undefined : editForm.status,
      notes: editForm.notes || undefined
    }),
    onSuccess: () => { invalidate(); setEditing(null); setToast(t('ippool.toast.updated')) },
    onError
  })
  const deleteMutation = useMutation({
    mutationFn: () => ipPoolApi.remove(toDelete!.id),
    onSuccess: () => { invalidate(); setToDelete(null); setToast(t('ippool.toast.removed')) },
    onError
  })

  function openEdit (row: IpPoolEntry) {
    setEditForm({
      gateway: row.gateway || '', mtu: String(row.mtu || ''),
      status: row.status === 'assigned' ? 'free' : row.status, notes: row.notes || ''
    })
    setError(null)
    setEditing(row)
  }

  const rows = query.data?.data || []
  const counts = useMemo(() => {
    const c = { free: 0, assigned: 0, reserved: 0 }
    for (const r of rows) c[r.status] = (c[r.status] || 0) + 1
    return c
  }, [rows])

  const columns: GridColDef<IpPoolEntry>[] = useMemo(() => [
    {
      field: 'ip_address', headerName: t('ippool.ipAddress'), flex: 1, minWidth: 150,
      renderCell: (p) => <code>{p.row.ip_address}/{p.row.prefix_len}</code>
    },
    {
      field: 'status', headerName: t('ippool.status'), width: 130,
      renderCell: (p) => (
        <Chip size="small" variant="outlined" label={STATUS_LABEL[p.row.status]} color={STATUS_COLOR[p.row.status]} />
      )
    },
    { field: 'vm_name', headerName: t('ippool.vm'), width: 160, valueGetter: (_v, row) => row.vm_name || '—' },
    { field: 'gateway', headerName: t('ippool.gateway'), width: 150 },
    { field: 'mtu', headerName: 'MTU', width: 90 },
    { field: 'notes', headerName: t('ippool.notes'), flex: 1, minWidth: 160, valueGetter: (_v, row) => row.notes || '' },
    {
      field: 'actions', headerName: '', width: 100, sortable: false, filterable: false,
      align: 'right', headerAlign: 'right',
      renderCell: (p) => canWrite
        ? (
          <Stack direction="row">
            <IconButton size="small" onClick={() => openEdit(p.row)}><EditIcon fontSize="small" /></IconButton>
            <Tooltip title={p.row.status === 'assigned' ? t('ippool.inUse') : t('ippool.removeFromPool')}>
              <span>
                <IconButton size="small" disabled={p.row.status === 'assigned'} onClick={() => setToDelete(p.row)}>
                  <DeleteIcon fontSize="small" />
                </IconButton>
              </span>
            </Tooltip>
          </Stack>
          )
        : null
    }
  ], [canWrite])

  return (
    <Box>
      <PageHeader title={t('ippool.title')} subtitle={t('ippool.subtitle')}>
        <Stack direction="row" spacing={1}>
          <TextField select size="small" label={t('ippool.status')} value={filter} sx={{ minWidth: 140 }}
            onChange={(e) => setFilter(e.target.value)}>
            <MenuItem value="">{t('ippool.all')}</MenuItem>
            <MenuItem value="free">{t('ippool.free')}</MenuItem>
            <MenuItem value="assigned">{t('ippool.assigned')}</MenuItem>
            <MenuItem value="reserved">{t('ippool.reserved')}</MenuItem>
          </TextField>
          {canWrite && <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>{t('ippool.add')}</Button>}
        </Stack>
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {/* Arriba de la grilla a propósito: decide si estas direcciones se
          entregan o no, así que leerlo después de la tabla sería leerlo tarde. */}
      {canManagePublicIp && <DedicatedIpCard />}

      {aviso && (
        <Alert severity="warning" onClose={() => setAviso(null)} sx={{ mb: 2 }}>
          <Typography variant="body2" sx={{ mb: 1 }}>{aviso.split('\n')[0]}</Typography>
          <Box component="pre" sx={{
            m: 0, p: 1, borderRadius: 1, bgcolor: 'action.hover',
            fontSize: 12, overflowX: 'auto', whiteSpace: 'pre'
          }}>
            {aviso.split('\n').slice(1).join('\n')}
          </Box>
        </Alert>
      )}

      <Grid container spacing={2} sx={{ mb: 2 }}>
        {(['free', 'assigned', 'reserved'] as const).map((s) => (
          <Grid size={{ xs: 4 }} key={s}>
            <Card variant="outlined">
              <CardContent sx={{ py: 1.5 }}>
                <Typography variant="h5" fontWeight={600}>{counts[s]}</Typography>
                <Typography variant="caption" color="text.secondary">{STATUS_LABEL[s]}</Typography>
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>

      <DataGrid
        rows={rows} columns={columns} loading={query.isLoading} autoHeight disableRowSelectionOnClick
        sx={{ bgcolor: 'background.paper' }} localeText={{ noRowsLabel: t('ippool.empty') }}
      />

      <Dialog open={createOpen} onClose={() => setCreateOpen(false)} fullWidth maxWidth="xs">
        <DialogTitle>{t('ippool.addTitle')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField label={t('ippool.ipAddress')} fullWidth value={createForm.ip_address}
              onChange={(e) => setCreateForm({ ...createForm, ip_address: e.target.value })} />
            <TextField label={t('ippool.prefix')} type="number" fullWidth value={createForm.prefix_len}
              helperText={t('ippool.prefixHint')} onChange={(e) => setCreateForm({ ...createForm, prefix_len: e.target.value })} />
            <TextField label={t('ippool.gateway')} fullWidth value={createForm.gateway}
              onChange={(e) => setCreateForm({ ...createForm, gateway: e.target.value })} />
            <TextField label="MTU" type="number" fullWidth value={createForm.mtu}
              helperText={t('ippool.mtuHint')} onChange={(e) => setCreateForm({ ...createForm, mtu: e.target.value })} />
            <TextField select label={t('ippool.status')} fullWidth value={createForm.status}
              onChange={(e) => setCreateForm({ ...createForm, status: e.target.value })}>
              <MenuItem value="free">{t('ippool.stateFree')}</MenuItem>
              <MenuItem value="reserved">{t('ippool.stateReserved')}</MenuItem>
            </TextField>
            <TextField label={t('ippool.notes')} fullWidth value={createForm.notes}
              onChange={(e) => setCreateForm({ ...createForm, notes: e.target.value })} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreateOpen(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={!createForm.ip_address || createMutation.isPending}
            onClick={() => { setError(null); createMutation.mutate() }}>{t('ippool.add')}</Button>
        </DialogActions>
      </Dialog>

      <Dialog open={Boolean(editing)} onClose={() => setEditing(null)} fullWidth maxWidth="xs">
        <DialogTitle>{t('ippool.editTitle', { ip: editing?.ip_address || '' })}</DialogTitle>
        <DialogContent>
          {editing?.status === 'assigned' && (
            <Alert severity="info" sx={{ mb: 2 }}>
              <Trans k="ippool.assignedTo" c={{ b: <b /> }} v={{ vm: editing.vm_name || '' }} />
            </Alert>
          )}
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField label={t('ippool.gateway')} fullWidth value={editForm.gateway}
              onChange={(e) => setEditForm({ ...editForm, gateway: e.target.value })} />
            <TextField label="MTU" type="number" fullWidth value={editForm.mtu}
              onChange={(e) => setEditForm({ ...editForm, mtu: e.target.value })} />
            <TextField select label={t('ippool.status')} fullWidth value={editForm.status}
              disabled={editing?.status === 'assigned'}
              onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
              <MenuItem value="free">{t('ippool.stateFree')}</MenuItem>
              <MenuItem value="reserved">{t('ippool.stateReserved')}</MenuItem>
            </TextField>
            <TextField label={t('ippool.notes')} fullWidth value={editForm.notes}
              onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditing(null)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={updateMutation.isPending}
            onClick={() => { setError(null); updateMutation.mutate() }}>{t('common.actions.save')}</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={t('ippool.removeTitle')}
        loading={deleteMutation.isPending}
        message={<>{t('ippool.removeBody')} <b>{toDelete?.ip_address}</b>{t('ippool.removeTail')}</>}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setToDelete(null)}
      />

      {toast}
    </Box>
  )
}
