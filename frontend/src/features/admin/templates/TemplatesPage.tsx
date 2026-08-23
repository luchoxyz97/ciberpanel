import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, Grid2 as Grid, Card, CardContent, Chip, IconButton,
  Dialog, DialogTitle, DialogContent, DialogActions, TextField, MenuItem, Alert,
  Switch, FormControlLabel, Tooltip
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import WindowsIcon from '@mui/icons-material/DesktopWindowsOutlined'
import EditIcon from '@mui/icons-material/EditOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import { templatesApi, type OsTemplate } from '../../../api/endpoints'
import LinearProgress from '@mui/material/LinearProgress'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { BuildWindowsDialog } from './BuildWindowsDialog'
import { PlanesDeLaPlantilla } from './PlanesDeLaPlantilla'
import { openConsoleWindow } from '../../vms/consoleWindow'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { errorMessage } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'
import { Trans } from '../../../i18n/Trans'

const EMPTY = {
  name: '', os_family: 'linux', os_variant: '', image_path: '',
  min_disk_gb: '10', min_memory_mb: '1024', default_user: '',
  provisioner: 'cloud-init', windows_branch: '', enabled: true,
  // Las dos arrancan apagadas, igual que el default de la columna: una imagen
  // recién dada de alta no se ofrece hasta que alguien lo decide.
  en_gratis: false, en_paga: false
}

const OS_ICON: Record<string, string> = {
  ubuntu: '🟠', debian: '🔴', almalinux: '🔵', win2k22: '🪟', win10: '🪟'
}

/**
 * Dónde se ofrece una imagen: las dos casillas que son LA compuerta del ciber.
 *
 * Vive suelto y no adentro de la tarjeta porque se usa en tres lugares —el
 * listado, el alta y la publicación— y son la misma pregunta. Duplicar el par
 * de interruptores es duplicar la explicación de qué significa que las dos
 * estén apagadas, que es lo único que hay que entender acá.
 */
export function DondeSeOfrece ({ enGratis, enPaga, disabled, onChange }: {
  enGratis: boolean
  enPaga: boolean
  disabled?: boolean
  onChange: (campo: 'en_gratis' | 'en_paga', valor: boolean) => void
}) {
  const tr = useT()
  return (
    <Stack direction="row" spacing={2}>
      <FormControlLabel
        control={<Switch size="small" checked={enGratis} disabled={disabled}
          onChange={(e) => onChange('en_gratis', e.target.checked)} />}
        label={<Typography variant="caption">{tr('templates.offeredFree')}</Typography>}
      />
      <FormControlLabel
        control={<Switch size="small" checked={enPaga} disabled={disabled}
          onChange={(e) => onChange('en_paga', e.target.checked)} />}
        label={<Typography variant="caption">{tr('templates.offeredPaid')}</Typography>}
      />
    </Stack>
  )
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
  const [buildOpen, setBuildOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({ queryKey: qk.templates, queryFn: templatesApi.list, staleTime: CATALOGO_STALE_MS })

  /*
    Los armados en curso. Existe para poder CERRAR el diálogo de publicación,
    irse, y volver a mirar desde otro dispositivo: una conversión de 12 GB tarda
    minutos y este panel se administra desde el teléfono, donde la pantalla se
    bloquea sola. Sin este banner, cerrar el diálogo equivaldría a perder de
    vista el trabajo.

    Solo se sondea si hay `templates.write`: quien no puede publicar no tiene
    nada que mirar acá.
  */
  const armados = useQuery({
    queryKey: qk.templateBuilds,
    queryFn: () => templatesApi.builds(true),
    enabled: canWrite,
    /*
      5 s con algo activo y no 3: el diálogo de publicación ya sondea su propio
      armado más seguido, y una instalación de Windows dura 40 minutos — a 3 s
      serían ochocientas consultas para mirar una fase que casi nunca cambia.
    */
    refetchInterval: (q) => (q.state.data && q.state.data.length ? 5000 : 15000)
  })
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
      // `null` y no `undefined`: en un PATCH hay que poder BORRAR la rama, y
      // `undefined` desaparece al serializar el JSON.
      windows_branch: form.windows_branch || null,
      enabled: form.enabled,
      // Antes no viajaban, así que crear desde este diálogo dejaba la imagen sin
      // ofrecerse en ninguna clase y había que ir a buscar los interruptores de
      // la tarjeta para terminar el alta.
      en_gratis: form.en_gratis,
      en_paga: form.en_paga
    }
  }

  const saveMutation = useMutation({
    mutationFn: () => (editing ? templatesApi.update(editing.id, body()) : templatesApi.create(body())),
    onSuccess: () => { invalidate(); closeDialog(); setToast(editing ? tr('templates.toast.updated') : tr('templates.toast.created')) },
    onError
  })
  const deleteMutation = useMutation({
    mutationFn: () => templatesApi.remove(toDelete!.id),
    onSuccess: () => { invalidate(); setToDelete(null); setToast(tr('templates.toast.deleted')) },
    onError
  })
  /*
    OPTIMISTA, Y NO ES POR VELOCIDAD: ES PARA QUE NO SE DESTILDE SOLO.

    Los dos interruptores son controlados, así que su estado sale de lo que
    devolvió el servidor. Sin actualizar la caché al vuelo, tocar «Gratis» no
    movía nada en pantalla hasta que volviera el refetch, y quien tocaba
    «Paga» enseguida veía llegar el refetch del PRIMER pedido —que todavía trae
    `en_paga: false`— y el interruptor recién marcado se apagaba solo. Se
    reportó tal cual: «es como que se destilda uno de ellos».

    Con `onMutate` el interruptor responde al toque, y en `onSuccess` la caché
    se corrige con la fila que devuelve el PATCH en vez de volver a pedir el
    listado —lo que además elimina la carrera entre dos refetch—. El `...t`
    conserva lo que el PATCH no devuelve, como los planes.
  */
  const ofrecerMutation = useMutation({
    mutationFn: ({ id, campo, valor }: { id: number, campo: 'en_gratis' | 'en_paga', valor: boolean }) =>
      templatesApi.update(id, { [campo]: valor }),
    onMutate: async ({ id, campo, valor }) => {
      await qc.cancelQueries({ queryKey: qk.templates })
      const antes = qc.getQueryData<OsTemplate[]>(qk.templates)
      qc.setQueryData<OsTemplate[]>(qk.templates, (viejo) =>
        (viejo || []).map((t) => (t.id === id ? { ...t, [campo]: valor } : t)))
      return { antes }
    },
    onSuccess: (fila) => {
      qc.setQueryData<OsTemplate[]>(qk.templates, (viejo) =>
        (viejo || []).map((t) => (t.id === fila.id ? { ...t, ...fila } : t)))
    },
    onError: (e, _v, contexto) => {
      // Se vuelve a lo que había: dejar el interruptor movido haría creer que
      // se guardó.
      if (contexto?.antes) qc.setQueryData(qk.templates, contexto.antes)
      setError(errorMessage(e, tr('templates.offeredFailed')))
    }
  })

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: number, enabled: boolean }) => templatesApi.update(id, { enabled }),
    onSuccess: () => { invalidate(); setToast(tr('templates.toast.updated')) },
    onError
  })

  function openCreate () { setEditing(null); setForm(EMPTY); setError(null); setOpen(true) }
  function openEdit (t: OsTemplate) {
    setEditing(t)
    setForm({
      name: t.name, os_family: t.os_family, os_variant: t.os_variant || '', image_path: t.image_path,
      min_disk_gb: String(t.min_disk_gb), min_memory_mb: String(t.min_memory_mb),
      default_user: t.default_user || '', provisioner: t.provisioner,
      windows_branch: t.windows_branch || '', enabled: t.enabled,
      en_gratis: Boolean(t.en_gratis), en_paga: Boolean(t.en_paga)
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
            <Trans k="templates.subtitle" c={{ c: <code /> }} />
          </Typography>
        </Box>
        {canWrite && (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
            {/* Armar Windows solo: es la acción que reemplaza a los scripts de
                consola, así que va primero aunque «Nueva» sea la genérica. */}
            <Button variant="contained" startIcon={<WindowsIcon />} onClick={() => setBuildOpen(true)}>
              {tr('templates.build.action')}
            </Button>
            <Button variant="outlined" startIcon={<AddIcon />} onClick={openCreate}>{tr('templates.new')}</Button>
          </Stack>
        )}
      </Stack>

      {error && !open && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {(armados.data || []).map((b) => (
        <Alert
          severity="info"
          key={b.id}
          sx={{ mb: 2 }}
          /*
            Durante la instalación no hay progreso que sondear —Windows Setup no
            reporta nada hacia afuera—, así que lo único honesto que se puede
            ofrecer es la consola para mirarlo.
          */
          action={b.state === 'instalando' && b.vm_id
            ? (
              <Button size="small" onClick={() => openConsoleWindow(b.vm_id!)}>
                {tr('templates.builds.openConsole')}
              </Button>
              )
            : undefined}
        >
          <Typography variant="body2">
            {tr('templates.builds.running', { vm: b.vm_name || '—' })} · {tr(`templates.publish.phase.${b.state}`)}
          </Typography>
          <LinearProgress
            variant={b.percent ? 'determinate' : 'indeterminate'}
            value={b.percent}
            sx={{ mt: 1 }}
          />
          <Typography variant="caption" color="text.secondary">{b.detail}</Typography>
        </Alert>
      ))}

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

                {/* Dónde se ofrece esta imagen. Es LA compuerta del ciber: un
                    Windows marcado sólo en «Paga» no se le ofrece a nadie que no
                    haya cargado tiempo, y una imagen sin ninguna marca existe
                    pero no la ve ningún cliente — que es lo que hace falta
                    mientras se está armando. */}
                <Box sx={{ mt: 1 }}>
                  <DondeSeOfrece
                    enGratis={Boolean(t.en_gratis)} enPaga={Boolean(t.en_paga)} disabled={!canWrite}
                    onChange={(campo, valor) => ofrecerMutation.mutate({ id: t.id, campo, valor })}
                  />
                  {/* Sin ninguna marca la imagen existe y no la pide nadie. Es un
                      estado legítimo —una que se está probando— y también el que
                      queda por olvido, así que se dice en vez de suponerse. */}
                  {!t.en_gratis && !t.en_paga && (
                    <Chip size="small" color="warning" variant="outlined" sx={{ mt: 0.5 }}
                      label={tr('templates.offeredNowhere')} />
                  )}
                </Box>

                {/* Y cuánta máquina entrega en cada plan. Va acá, debajo de
                    «dónde se ofrece», porque son la misma decisión mirada dos
                    veces: primero si se ofrece, y después con qué. */}
                <PlanesDeLaPlantilla
                  plantilla={t}
                  disabled={!canWrite}
                  onCambio={invalidate}
                  onError={setError}
                />

                <Stack direction="row" spacing={1} sx={{ mt: 1.5 }} flexWrap="wrap" useFlexGap>
                  <Chip size="small" variant="outlined" label={tr('templates.minDisk', { gb: t.min_disk_gb })} />
                  <Chip size="small" variant="outlined" label={tr('templates.minMemory', { mb: t.min_memory_mb })} />
                  {t.default_user && <Chip size="small" variant="outlined" label={t.default_user} />}
                  {/*
                    La rama importa: en la CLIENTE la cuenta Administrator llega
                    deshabilitada y el panel tiene que compensarlo. Antes las dos
                    plantillas Windows se veían idénticas, con el mismo 🪟.
                  */}
                  {t.windows_branch && (
                    <Tooltip title={tr(`templates.windowsBranch.${t.windows_branch}.hint`)}>
                      <Chip size="small" variant="outlined" color={t.windows_branch === 'client' ? 'warning' : 'default'}
                        label={tr(`templates.windowsBranch${t.windows_branch === 'client' ? 'Client' : 'Server'}`)} />
                    </Tooltip>
                  )}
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
                    label={<Typography variant="caption">{tr(t.enabled ? 'templates.listed' : 'templates.hidden')}</Typography>}
                  />
                )}
              </CardContent>
            </Card>
          </Grid>
        ))}
        {query.data?.length === 0 && (
          <Grid size={12}>
            <Alert severity="info">
              {tr('templates.emptyHelpNew')}
            </Alert>
          </Grid>
        )}
      </Grid>

      <Dialog open={open} onClose={closeDialog} fullWidth maxWidth="sm">
        <DialogTitle>{editing ? tr('templates.editTitle') : tr('templates.new')}</DialogTitle>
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
                  default_user: e.target.value === 'windows' ? 'Administrator' : form.default_user,
                  // La rama solo significa algo en Windows; al volver a Linux se
                  // limpia, o el backend rechaza el alta.
                  windows_branch: e.target.value === 'windows' ? form.windows_branch : ''
                })}>
                <MenuItem value="linux">Linux</MenuItem>
                <MenuItem value="windows">Windows</MenuItem>
              </TextField>
            </Grid>
            {form.os_family === 'windows' && (
              <Grid size={{ xs: 12, sm: 6 }}>
                <TextField select fullWidth label={tr('templates.windowsBranch')} value={form.windows_branch}
                  helperText={tr('templates.windowsBranchHint')}
                  onChange={(e) => setForm({ ...form, windows_branch: e.target.value })}>
                  <MenuItem value="">{tr('templates.windowsBranchUnset')}</MenuItem>
                  <MenuItem value="server">{tr('templates.windowsBranchServer')}</MenuItem>
                  <MenuItem value="client">{tr('templates.windowsBranchClient')}</MenuItem>
                </TextField>
              </Grid>
            )}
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
            <Grid size={12}>
              <Typography variant="subtitle2">{tr('templates.offeredIn')}</Typography>
              <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
                {tr('templates.offeredInHint')}
              </Typography>
              <DondeSeOfrece
                enGratis={form.en_gratis} enPaga={form.en_paga}
                onChange={(campo, valor) => setForm({ ...form, [campo]: valor })}
              />
            </Grid>
          </Grid>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>{tr('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={saveMutation.isPending}
            onClick={() => { setError(null); saveMutation.mutate() }}>
            {editing ? tr('common.actions.save') : tr('common.actions.create')}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(toDelete)}
        title={tr('templates.deleteTitle')}
        loading={deleteMutation.isPending}
        message={<>{tr('templates.removeBody')} <b>{toDelete?.name}</b>{tr('templates.removeTail')}</>}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setToDelete(null)}
      />

      <BuildWindowsDialog
        open={buildOpen}
        onClose={() => setBuildOpen(false)}
        onStarted={() => setToast(tr('templates.build.started'))}
      />

      {toast}
    </Box>
  )
}
