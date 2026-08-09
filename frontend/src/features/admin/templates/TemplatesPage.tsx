import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, Grid2 as Grid, Card, CardContent, Chip, IconButton,
  Dialog, DialogTitle, DialogContent, DialogActions, TextField, MenuItem, Alert,
  Switch, FormControlLabel, Tooltip
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import EditIcon from '@mui/icons-material/EditOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import { templatesApi, type OsTemplate } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { errorMessage } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'

const EMPTY = {
  name: '', os_family: 'linux', os_variant: '', image_path: '',
  min_disk_gb: '10', min_memory_mb: '1024', default_user: '',
  provisioner: 'cloud-init', enabled: true
}

const OS_ICON: Record<string, string> = {
  ubuntu: '🟠', debian: '🔴', almalinux: '🔵', win2k22: '🪟', win10: '🪟'
}

export function TemplatesPage () {
  const tr = useT()
  const qc = useQueryClient()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canWrite = hasPermission('templates.write')

  const [form, setForm] = useState(EMPTY)
  const [editing, setEditing] = useState<OsTemplate | null>(null)
  const [open, setOpen] = useState(false)
  const [toDelete, setToDelete] = useState<OsTemplate | null>(null)
  const [error, setError] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({ queryKey: qk.templates, queryFn: templatesApi.list, staleTime: CATALOGO_STALE_MS })
  const invalidate = () => qc.invalidateQueries({ queryKey: qk.templates })
  const onError = (e: unknown) => setError(errorMessage(e))

  function body () {
    return {
      name: form.name,
      os_family: form.os_family,
      os_variant: form.os_variant || undefined,
      image_path: form.image_path,
      min_disk_gb: Number(form.min_disk_gb),
      min_memory_mb: Number(form.min_memory_mb),
      default_user: form.default_user || undefined,
      provisioner: form.provisioner,
      enabled: form.enabled
    }
  }

  const saveMutation = useMutation({
    mutationFn: () => (editing ? templatesApi.update(editing.id, body()) : templatesApi.create(body())),
    onSuccess: () => { invalidate(); closeDialog(); setToast(editing ? 'Plantilla actualizada' : 'Plantilla creada') },
    onError
  })
  const deleteMutation = useMutation({
    mutationFn: () => templatesApi.remove(toDelete!.id),
    onSuccess: () => { invalidate(); setToDelete(null); setToast('Plantilla eliminada') },
    onError
  })
  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: number, enabled: boolean }) => templatesApi.update(id, { enabled }),
    onSuccess: () => { invalidate(); setToast('Plantilla actualizada') },
    onError
  })

  function openCreate () { setEditing(null); setForm(EMPTY); setError(null); setOpen(true) }
  function openEdit (t: OsTemplate) {
    setEditing(t)
    setForm({
      name: t.name, os_family: t.os_family, os_variant: t.os_variant || '', image_path: t.image_path,
      min_disk_gb: String(t.min_disk_gb), min_memory_mb: String(t.min_memory_mb),
      default_user: t.default_user || '', provisioner: t.provisioner, enabled: t.enabled
    })
    setError(null)
    setOpen(true)
  }
  function closeDialog () { setOpen(false); setEditing(null) }

  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" alignItems={{ sm: 'center' }} spacing={2} sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5">{tr('templates.title')}</Typography>
          <Typography variant="body2" color="text.secondary">
            Imágenes base que se clonan al crear una VM. Ver <code>docs/plantillas.md</code> para armar nuevas.
          </Typography>
        </Box>
        {canWrite && <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}>{tr('templates.new')}</Button>}
      </Stack>

      {error && !open && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      <Grid container spacing={2}>
        {(query.data || []).map((t) => (
          <Grid size={{ xs: 12, sm: 6, md: 4 }} key={t.id}>
            <Card variant="outlined" sx={{ height: '100%', opacity: t.enabled ? 1 : 0.6 }}>
              <CardContent>
                <Stack direction="row" spacing={1.5} alignItems="flex-start" justifyContent="space-between">
                  <Stack direction="row" spacing={1.5} alignItems="center" sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontSize: 30 }}>{OS_ICON[t.os_variant || ''] || '💿'}</Typography>
                    <Box sx={{ minWidth: 0 }}>
                      <Typography variant="subtitle2" noWrap>{t.name}</Typography>
                      <Typography variant="caption" color="text.secondary">{t.os_family} · {t.provisioner}</Typography>
                    </Box>
                  </Stack>
                  {canWrite && (
                    <Stack direction="row">
                      <IconButton size="small" onClick={() => openEdit(t)}><EditIcon fontSize="small" /></IconButton>
                      <IconButton size="small" onClick={() => setToDelete(t)}><DeleteIcon fontSize="small" /></IconButton>
                    </Stack>
                  )}
                </Stack>

                <Stack direction="row" spacing={1} sx={{ mt: 1.5 }} flexWrap="wrap" useFlexGap>
                  <Chip size="small" variant="outlined" label={`mín. ${t.min_disk_gb} GB`} />
                  <Chip size="small" variant="outlined" label={`mín. ${t.min_memory_mb} MB`} />
                  {t.default_user && <Chip size="small" variant="outlined" label={t.default_user} />}
                  {t.image_exists === false && (
                    <Tooltip title={tr('templates.missingImage')}>
                      <Chip size="small" color="error" label={tr('templates.missingImageChip')} />
                    </Tooltip>
                  )}
                </Stack>

                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, wordBreak: 'break-all' }}>
                  {t.image_path}
                </Typography>

                {canWrite && (
                  <FormControlLabel
                    sx={{ mt: 1 }}
                    control={
                      <Switch size="small" checked={t.enabled} disabled={toggleMutation.isPending}
                        onChange={(e) => toggleMutation.mutate({ id: t.id, enabled: e.target.checked })} />
                    }
                    label={<Typography variant="caption">{t.enabled ? 'Disponible' : 'Oculta'}</Typography>}
                  />
                )}
              </CardContent>
            </Card>
          </Grid>
        ))}
        {query.data?.length === 0 && (
          <Grid size={12}>
            <Alert severity="info">
              No hay plantillas cargadas. Corré <code>npx knex seed:run --specific=03_os_templates.js</code> en
              el backend para registrar las imágenes que estén en <code>/var/lib/libvirt/templates</code>.
            </Alert>
          </Grid>
        )}
      </Grid>

      <Dialog open={open} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>{editing ? 'Editar plantilla' : 'Nueva plantilla'}</DialogTitle>
        <DialogContent>
          <ErrorAlert error={error} />
          <Grid container spacing={2} sx={{ mt: 0 }}>
            <Grid size={12}>
              <TextField fullWidth label={tr('templates.name')} value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </Grid>
            <Grid size={12}>
              <TextField fullWidth label={tr('templates.imagePath')} value={form.image_path}
                helperText={tr('templates.imagePathHint')}
                onChange={(e) => setForm({ ...form, image_path: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField select fullWidth label={tr('templates.family')} value={form.os_family}
                onChange={(e) => setForm({
                  ...form,
                  os_family: e.target.value,
                  // El provisioner va atado a la familia: cloud-init no corre en
                  // Windows y cloudbase-init no corre en Linux.
                  provisioner: e.target.value === 'windows' ? 'cloudbase-init' : 'cloud-init',
                  default_user: e.target.value === 'windows' ? 'Administrator' : form.default_user
                })}>
                <MenuItem value="linux">Linux</MenuItem>
                <MenuItem value="windows">Windows</MenuItem>
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField select fullWidth label={tr('templates.provisioner')} value={form.provisioner}
                onChange={(e) => setForm({ ...form, provisioner: e.target.value })}>
                <MenuItem value="cloud-init">cloud-init (Linux)</MenuItem>
                <MenuItem value="cloudbase-init">cloudbase-init (Windows)</MenuItem>
                <MenuItem value="none">{tr('templates.provNone')}</MenuItem>
              </TextField>
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth label={tr('templates.variant')} value={form.os_variant}
                helperText={tr('templates.variantHint')}
                onChange={(e) => setForm({ ...form, os_variant: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth label={tr('templates.defaultUser')} value={form.default_user}
                onChange={(e) => setForm({ ...form, default_user: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth type="number" label={tr('templates.minDiskGb')} value={form.min_disk_gb}
                helperText={tr('templates.minDiskHint')}
                onChange={(e) => setForm({ ...form, min_disk_gb: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 6 }}>
              <TextField fullWidth type="number" label={tr('templates.minMemoryMb')} value={form.min_memory_mb}
                onChange={(e) => setForm({ ...form, min_memory_mb: e.target.value })} />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>{tr('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={saveMutation.isPending}
            onClick={() => { setError(null); saveMutation.mutate() }}>
            {editing ? 'Guardar' : 'Crear'}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={tr('templates.deleteTitle')}
        loading={deleteMutation.isPending}
        message={<>{tr('templates.removeBody')} <b>{toDelete?.name}</b> del catálogo. El archivo .qcow2 no se borra del disco.
          Si hay VMs creadas a partir de ella, el backend rechaza la baja.</>}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setToDelete(null)}
      />

      {toast}
    </Box>
  )
}
