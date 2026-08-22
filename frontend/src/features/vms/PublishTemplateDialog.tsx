import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Stack, TextField,
  Typography, Alert, MenuItem, LinearProgress, Grid2 as Grid, Box, Switch, FormControlLabel
} from '@mui/material'
import { vmsApi, templatesApi, type Vm, type PublishPreflight, type TemplateBuild } from '../../api/endpoints'
import { DondeSeOfrece } from '../admin/templates/TemplatesPage'
import { CATALOGO_STALE_MS } from '../../app/queryClient'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'

/**
 * Publicar una VM como plantilla del catálogo.
 *
 * Tres decisiones que explican cómo está armado:
 *
 * - **El formulario llega relleno.** `virt-inspector` lee el disco y devuelve
 *   familia, distro, versión y rama; el mínimo de disco sale del tamaño virtual
 *   del origen. Escribir eso a mano es de donde salían los errores.
 * - **`problemas` bloquea y `avisos` no.** El aviso que importa —«esta imagen no
 *   trae cloud-init»— describe una plantilla que va a funcionar mal, no una que
 *   no se pueda crear: la decisión es del operador y el panel se la pone
 *   delante en vez de tomarla por él.
 * - **El progreso se sigue por una fila, no por el request.** La conversión de
 *   un Windows tarda minutos y este panel se administra desde el teléfono: se
 *   puede cerrar el diálogo, irse, y volver a mirar desde el banner de
 *   Plantillas.
 */
export function PublishTemplateDialog ({ vm, open, onClose, onDone }: {
  vm: Vm
  open: boolean
  onClose: () => void
  onDone: (mensaje: string) => void
}) {
  const t = useT()
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [buildId, setBuildId] = useState<number | null>(null)
  const [form, setForm] = useState<Record<string, string>>({})
  const [enabled, setEnabled] = useState(true)
  // Se pregunta acá y no después de publicar: la conversión tarda minutos, el
  // diálogo está hecho para cerrarse e irse, y una imagen que aterriza sin
  // marcas queda esperando que alguien se acuerde de volver a marcarla.
  const [ofrecer, setOfrecer] = useState({ en_gratis: false, en_paga: false })
  const [reemplazar, setReemplazar] = useState('')

  const preview = useQuery<PublishPreflight>({
    queryKey: [...qk.vm(vm.id), 'publish-preview'],
    queryFn: () => vmsApi.publishPreview(vm.id),
    enabled: open && buildId === null,
    // Siempre fresco: entre que se abrió el diálogo y se confirma, la VM pudo
    // encenderse o alguien pudo lanzar otra publicación.
    staleTime: 0
  })

  const catalogo = useQuery({
    queryKey: qk.templates, queryFn: templatesApi.list, staleTime: CATALOGO_STALE_MS, enabled: open
  })

  // El formulario se siembra una vez, cuando llega el preflight. Después es del
  // operador: re-sembrarlo en cada refetch le borraría lo que estuvo escribiendo.
  const sugerido = preview.data?.sugerido
  useEffect(() => {
    if (!sugerido) return
    setForm({
      name: sugerido.name || vm.name,
      os_family: sugerido.os_family,
      os_variant: sugerido.os_variant || '',
      windows_branch: sugerido.windows_branch || '',
      provisioner: sugerido.provisioner,
      min_disk_gb: String(sugerido.min_disk_gb),
      min_memory_mb: String(sugerido.min_memory_mb),
      default_user: sugerido.default_user || ''
    })
  }, [sugerido, vm.name])

  const build = useQuery<TemplateBuild>({
    queryKey: qk.templateBuild(buildId || 0),
    queryFn: () => templatesApi.build(buildId!),
    enabled: buildId !== null,
    // Mismo patrón que ProvisioningDialog: el sondeo se apaga solo al terminar.
    refetchInterval: (q) => (q.state.data && ['listo', 'error'].includes(q.state.data.state) ? false : 3000)
  })

  const publicar = useMutation({
    mutationFn: () => vmsApi.publishTemplate(vm.id, {
      name: form.name,
      os_family: form.os_family,
      os_variant: form.os_variant || null,
      windows_branch: form.os_family === 'windows' ? (form.windows_branch || null) : null,
      provisioner: form.provisioner,
      min_disk_gb: Number(form.min_disk_gb),
      min_memory_mb: Number(form.min_memory_mb),
      default_user: form.default_user || null,
      enabled,
      en_gratis: ofrecer.en_gratis,
      en_paga: ofrecer.en_paga,
      replace_template_id: reemplazar ? Number(reemplazar) : null
    }),
    onSuccess: (b) => { setBuildId(b.id); qc.invalidateQueries({ queryKey: qk.templateBuilds }) },
    onError: (e) => setError(errorMessage(e))
  })

  const estado = build.data?.state
  useEffect(() => {
    if (estado === 'listo') {
      qc.invalidateQueries({ queryKey: qk.templates })
      onDone(t('templates.publish.done', { name: form.name }))
    }
  }, [estado]) // eslint-disable-line react-hooks/exhaustive-deps

  function cerrar () {
    setError(null); setBuildId(null); setReemplazar(''); setEnabled(true)
    publicar.reset()
    onClose()
  }

  const bloqueado = (preview.data?.problemas.length || 0) > 0
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value })

  return (
    <Dialog open={open} onClose={cerrar} fullWidth maxWidth="sm">
      <DialogTitle>{t('templates.publish.title', { name: vm.name })}</DialogTitle>
      <DialogContent>
        <ErrorAlert error={error} onClose={() => setError(null)} />

        {/* --- En curso: la barra reemplaza al formulario --- */}
        {buildId !== null && (
          <Stack spacing={2} sx={{ mt: 1 }}>
            {build.data?.state === 'error'
              ? <Alert severity="error">{build.data.error}</Alert>
              : (
                <>
                  <Typography variant="body2">
                    {t(`templates.publish.phase.${build.data?.state || 'preparando'}`)}
                  </Typography>
                  <LinearProgress
                    variant={build.data?.percent ? 'determinate' : 'indeterminate'}
                    value={build.data?.percent || 0}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {build.data?.detail}
                  </Typography>
                </>
              )}
            {build.data?.state !== 'listo' && build.data?.state !== 'error' && (
              <Alert severity="info">{t('templates.publish.canLeave')}</Alert>
            )}
          </Stack>
        )}

        {/* --- Antes de empezar: veredicto + formulario --- */}
        {buildId === null && (
          <Stack spacing={2} sx={{ mt: 1 }}>
            {preview.isLoading && <LinearProgress />}
            {preview.isError && <Alert severity="error">{errorMessage(preview.error)}</Alert>}

            {preview.data?.problemas.map((p) => (
              <Alert severity="error" key={p}>{p}</Alert>
            ))}
            {preview.data?.avisos.map((a) => (
              <Alert severity="warning" key={a}>{a}</Alert>
            ))}

            {sugerido && (
              <Grid container spacing={2}>
                <Grid size={12}>
                  <TextField fullWidth label={t('templates.name')} value={form.name || ''} onChange={set('name')} />
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField select fullWidth label={t('templates.family')} value={form.os_family || 'linux'} onChange={set('os_family')}>
                    <MenuItem value="linux">Linux</MenuItem>
                    <MenuItem value="windows">Windows</MenuItem>
                  </TextField>
                </Grid>
                {form.os_family === 'windows' && (
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField select fullWidth label={t('templates.windowsBranch')} value={form.windows_branch || ''} onChange={set('windows_branch')}>
                      <MenuItem value="">{t('templates.windowsBranchUnset')}</MenuItem>
                      <MenuItem value="server">{t('templates.windowsBranchServer')}</MenuItem>
                      <MenuItem value="client">{t('templates.windowsBranchClient')}</MenuItem>
                    </TextField>
                  </Grid>
                )}
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField select fullWidth label={t('templates.provisioner')} value={form.provisioner || 'none'} onChange={set('provisioner')}>
                    <MenuItem value="cloud-init">cloud-init (Linux)</MenuItem>
                    <MenuItem value="cloudbase-init">cloudbase-init (Windows)</MenuItem>
                    <MenuItem value="none">{t('templates.provNone')}</MenuItem>
                  </TextField>
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth label={t('templates.variant')} value={form.os_variant || ''} onChange={set('os_variant')} />
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth label={t('templates.defaultUser')} value={form.default_user || ''} onChange={set('default_user')} />
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth type="number" label={t('templates.minDiskGb')} value={form.min_disk_gb || ''}
                    helperText={t('templates.publish.minDiskHint')} onChange={set('min_disk_gb')} />
                </Grid>
                <Grid size={{ xs: 12, sm: 6 }}>
                  <TextField fullWidth type="number" label={t('templates.minMemoryMb')} value={form.min_memory_mb || ''} onChange={set('min_memory_mb')} />
                </Grid>

                <Grid size={12}>
                  <TextField select fullWidth label={t('templates.publish.replace')} value={reemplazar}
                    helperText={t('templates.publish.replaceHint')}
                    onChange={(e) => setReemplazar(e.target.value)}>
                    <MenuItem value="">{t('templates.publish.replaceNone')}</MenuItem>
                    {(catalogo.data || []).map((tp) => (
                      <MenuItem key={tp.id} value={String(tp.id)}>{tp.name}</MenuItem>
                    ))}
                  </TextField>
                </Grid>
                <Grid size={12}>
                  <FormControlLabel
                    control={<Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />}
                    label={<Typography variant="body2">{t('templates.publish.enabled')}</Typography>}
                  />
                </Grid>
                <Grid size={12}>
                  <Typography variant="subtitle2">{t('templates.offeredIn')}</Typography>
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
                    {t('templates.offeredInHint')}
                  </Typography>
                  <DondeSeOfrece
                    enGratis={ofrecer.en_gratis} enPaga={ofrecer.en_paga}
                    onChange={(campo, valor) => setOfrecer({ ...ofrecer, [campo]: valor })}
                  />
                </Grid>
              </Grid>
            )}

            <Box>
              <Typography variant="caption" color="text.secondary">
                {t('templates.publish.timeWarning')}
              </Typography>
            </Box>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={cerrar}>
          {t(buildId !== null ? 'common.actions.close' : 'common.actions.cancel')}
        </Button>
        {buildId === null && (
          <Button
            variant="contained"
            disabled={bloqueado || !sugerido || publicar.isPending || !form.name}
            onClick={() => { setError(null); publicar.mutate() }}
          >
            {t('templates.publish.confirm')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
