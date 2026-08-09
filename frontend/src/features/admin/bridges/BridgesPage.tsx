import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, Grid2 as Grid, Card, CardContent, Chip,
  Dialog, DialogTitle, DialogContent, DialogActions, TextField, MenuItem, Alert,
  IconButton, Table, TableBody, TableCell, TableRow, Tooltip,
  FormControlLabel, Switch
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import EditIcon from '@mui/icons-material/EditOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import { bridgesApi, networkApi, type NetworkBridge } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { errorMessage } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { PageHeader } from '../../../shared/PageHeader'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'

const EMPTY = {
  name: '', mode: 'nat_shared', subnet_cidr: '', gateway_ip: '', mtu: '1400',
  nat_gateway_ip: '', is_default: false, enabled: true, notes: ''
}

export function BridgesPage () {
  const t = useT()
  const qc = useQueryClient()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('network.bridges.manage')
  const canResync = hasPermission('network.resync')

  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<NetworkBridge | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [toDelete, setToDelete] = useState<NetworkBridge | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({ queryKey: qk.bridges, queryFn: () => bridgesApi.list(), staleTime: CATALOGO_STALE_MS })
  const invalidate = () => qc.invalidateQueries({ queryKey: qk.bridges })
  const onError = (e: unknown) => setError(errorMessage(e))

  function body () {
    return {
      name: form.name,
      mode: form.mode,
      subnet_cidr: form.mode === 'nat_shared' ? form.subnet_cidr : undefined,
      gateway_ip: form.gateway_ip,
      mtu: Number(form.mtu),
      nat_gateway_ip: form.mode === 'nat_shared' && form.nat_gateway_ip ? form.nat_gateway_ip : undefined,
      is_default: form.is_default,
      enabled: form.enabled,
      notes: form.notes || undefined
    }
  }

  const saveMutation = useMutation({
    mutationFn: () => (editing ? bridgesApi.update(editing.id, body()) : bridgesApi.create(body())),
    onSuccess: () => { invalidate(); close(); setToast(editing ? 'Bridge actualizado' : 'Bridge creado') },
    onError
  })
  const deleteMutation = useMutation({
    mutationFn: () => bridgesApi.remove(toDelete!.id),
    onSuccess: () => { invalidate(); setToDelete(null); setToast('Bridge eliminado') },
    onError
  })
  const resyncMutation = useMutation({
    mutationFn: () => networkApi.resync(),
    onSuccess: () => setToast('Reglas de red regeneradas'),
    onError
  })

  function openCreate () { setEditing(null); setForm(EMPTY); setError(null); setOpen(true) }
  function openEdit (b: NetworkBridge) {
    setEditing(b)
    setForm({
      name: b.name, mode: b.mode, subnet_cidr: b.subnet_cidr || '', gateway_ip: b.gateway_ip,
      mtu: String(b.mtu), nat_gateway_ip: b.nat_gateway_ip || '',
      is_default: b.is_default, enabled: b.enabled, notes: b.notes || ''
    })
    setError(null)
    setOpen(true)
  }
  function close () { setOpen(false); setEditing(null) }

  return (
    <Box>
      <PageHeader title={t('bridges.title')} subtitle="Bridges del host y el modo de red que implementa cada uno. Infraestructura: solo Super Administrador.">
        <Stack direction="row" spacing={1}>
          {canResync && (
            <Button variant="outlined" disabled={resyncMutation.isPending} onClick={() => resyncMutation.mutate()}>
              Regenerar reglas
            </Button>
          )}
          {canManage && <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>{t('bridges.new')}</Button>}
        </Stack>
      </PageHeader>

      {error && !open && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      <Grid container spacing={2}>
        {(query.data || []).map((b) => (
          <Grid size={{ xs: 12, md: 6 }} key={b.id}>
            <Card variant="outlined" sx={{ height: '100%', opacity: b.enabled ? 1 : 0.6 }}>
              <CardContent>
                <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                  <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                    <Typography variant="subtitle1" fontWeight={600}><code>{b.name}</code></Typography>
                    {b.is_default && <Chip size="small" color="primary" label={t('bridges.default')} />}
                    <Chip size="small" variant="outlined"
                      label={b.mode === 'dedicated_ip' ? 'IP dedicada' : 'NAT compartida'} />
                    <Tooltip title={b.link_exists
                      ? 'La interfaz existe en el host'
                      : 'Declarada en la base pero sin interfaz en el host: falta el ifup'}>
                      <Chip size="small" color={b.link_exists ? 'success' : 'error'}
                        label={b.link_exists ? 'activo' : 'sin interfaz'} variant="outlined" />
                    </Tooltip>
                  </Stack>
                  {canManage && (
                    <Stack direction="row">
                      <IconButton size="small" onClick={() => openEdit(b)}><EditIcon fontSize="small" /></IconButton>
                      <IconButton size="small" onClick={() => setToDelete(b)}><DeleteIcon fontSize="small" /></IconButton>
                    </Stack>
                  )}
                </Stack>

                <Table size="small" sx={{ mt: 1 }}>
                  <TableBody>
                    <TableRow><TableCell>{t('bridges.subnet')}</TableCell><TableCell><code>{b.subnet_cidr || '—'}</code></TableCell></TableRow>
                    <TableRow><TableCell>{t('bridges.gateway')}</TableCell><TableCell><code>{b.gateway_ip}</code></TableCell></TableRow>
                    <TableRow><TableCell>MTU</TableCell><TableCell>{b.mtu}</TableCell></TableRow>
                    {b.mode === 'nat_shared' && (
                      <TableRow><TableCell>{t('bridges.natEgressIp')}</TableCell><TableCell><code>{b.nat_gateway_ip || '—'}</code></TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>

                {b.notes && (
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{b.notes}</Typography>
                )}
                {!b.link_exists && (
                  <Alert severity="warning" sx={{ mt: 1 }}>
                    Falta activarlo en el host: <code>ifup {b.name}</code>
                  </Alert>
                )}
              </CardContent>
            </Card>
          </Grid>
        ))}
      </Grid>

      <Dialog open={open} onClose={close} fullWidth maxWidth="sm">
        <DialogTitle>{editing ? 'Editar bridge' : 'Nuevo bridge'}</DialogTitle>
        <DialogContent>
          <ErrorAlert error={error} />
          <Alert severity="warning" sx={{ mb: 2 }}>
            El panel no crea la interfaz en el host: hay que declararla en
            <code> /etc/network/interfaces.d/</code> y levantarla con <code>ifup</code>.
          </Alert>
          <Grid container spacing={2}>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth label={t('bridges.ifName')} value={form.name}
                helperText={t('bridges.ifNameHint')}
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField select fullWidth label={t('bridges.mode')} value={form.mode}
                onChange={(e) => setForm({ ...form, mode: e.target.value })}>
                <MenuItem value="dedicated_ip">{t('bridges.modeDedicated')}</MenuItem>
                <MenuItem value="nat_shared">{t('bridges.modeNat')}</MenuItem>
              </TextField>
            </Grid>
            {form.mode === 'nat_shared' && (
              <>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth label={t('bridges.subnetCidr')} value={form.subnet_cidr}
                    helperText={t('bridges.subnetHint')} onChange={(e) => setForm({ ...form, subnet_cidr: e.target.value })} />
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth label={t('bridges.natEgress')} value={form.nat_gateway_ip}
                    onChange={(e) => setForm({ ...form, nat_gateway_ip: e.target.value })} />
                </Grid>
              </>
            )}
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth label={t('bridges.gatewayHost')} value={form.gateway_ip}
                onChange={(e) => setForm({ ...form, gateway_ip: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth type="number" label="MTU" value={form.mtu}
                helperText={t('bridges.mtuHint')} onChange={(e) => setForm({ ...form, mtu: e.target.value })} />
            </Grid>
            <Grid size={12}>
              <TextField fullWidth label={t('bridges.notes')} value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })} />
            </Grid>
            <Grid size={12}>
              <Stack direction="row" spacing={3}>
                <FormControlLabel
                  control={<Switch checked={form.is_default} onChange={(e) => setForm({ ...form, is_default: e.target.checked })} />}
                  label={t('bridges.isDefault')} />
                <FormControlLabel
                  control={<Switch checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />}
                  label={t('bridges.enabled')} />
              </Stack>
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={saveMutation.isPending}
            onClick={() => { setError(null); saveMutation.mutate() }}>{editing ? 'Guardar' : 'Crear'}</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={t('bridges.deleteTitle')}
        loading={deleteMutation.isPending}
        message={<>{t('bridges.removeBody')} <b>{toDelete?.name}</b> de la configuración del panel. Si hay VMs usándolo,
          el backend rechaza la baja. La interfaz del host no se toca.</>}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setToDelete(null)}
      />

      {toast}
    </Box>
  )
}
