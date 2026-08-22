import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Stack, TextField,
  Typography, Alert, MenuItem, LinearProgress, Grid2 as Grid, Chip, Box
} from '@mui/material'
import { templatesApi, hostApi, type WindowsEdition } from '../../../api/endpoints'
import { DondeSeOfrece } from './TemplatesPage'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { errorMessage } from '../../../shared/errorMessage'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'

const DEFAULTS = { vcpus: '8', memory_mb: '8192', disk_gb: '40' }

/**
 * Armar una plantilla Windows desatendida desde el panel.
 *
 * Lo que hace útil a esta pantalla no es el formulario: es que el **índice del
 * WIM, la carpeta de drivers virtio, la rama y la clave GVLK dejan de tecearse**.
 * Los cuatro salen de la edición que se elige del desplegable, y equivocarse en
 * cualquiera de ellos no daba ningún síntoma hasta que la imagen estaba
 * construida cuarenta minutos después.
 *
 * Leer las ediciones tarda unos segundos: el servidor monta el ISO y lee
 * `install.wim`, que son varios GB.
 */
export function BuildWindowsDialog ({ open, onClose, onStarted }: {
  open: boolean
  onClose: () => void
  onStarted: () => void
}) {
  const t = useT()
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [iso, setIso] = useState('')
  const [index, setIndex] = useState('')
  const [clave, setClave] = useState('')
  const [nombre, setNombre] = useState('')
  const [form, setForm] = useState(DEFAULTS)
  // Se decide al lanzar y no al final: esto tarda cuarenta minutos y el diálogo
  // está pensado para cerrarse e irse. La decisión viaja con el pedido y la
  // publicación encadenada la aplica sola.
  const [ofrecer, setOfrecer] = useState({ en_gratis: false, en_paga: false })

  const biblioteca = useQuery({
    queryKey: qk.hostIsos, queryFn: hostApi.isos, enabled: open, staleTime: CATALOGO_STALE_MS
  })

  const ediciones = useQuery<WindowsEdition[]>({
    queryKey: [...qk.templates, 'editions', iso],
    queryFn: () => templatesApi.editions(iso),
    enabled: open && Boolean(iso),
    // Montar el ISO y leer el WIM cuesta segundos: no se repite mientras el
    // diálogo esté abierto.
    staleTime: Infinity,
    retry: false
  })

  // Al cambiar de ISO se limpia todo lo que dependía del anterior: dejar el
  // índice puesto instalaría una edición distinta de la que muestra la pantalla.
  useEffect(() => { setIndex(''); setClave('') }, [iso])

  const elegida = (ediciones.data || []).find((e) => String(e.index) === index)
  useEffect(() => {
    if (elegida?.gvlk) setClave(elegida.gvlk)
  }, [elegida])

  const arrancar = useMutation({
    mutationFn: () => templatesApi.startBuild({
      name: nombre,
      iso,
      index: Number(index),
      product_key: clave || undefined,
      vcpus: Number(form.vcpus),
      memory_mb: Number(form.memory_mb),
      disk_gb: Number(form.disk_gb),
      en_gratis: ofrecer.en_gratis,
      en_paga: ofrecer.en_paga
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.templateBuilds })
      onStarted()
      cerrar()
    },
    onError: (e) => setError(errorMessage(e))
  })

  function cerrar () {
    setError(null); setIso(''); setIndex(''); setClave(''); setNombre(''); setForm(DEFAULTS)
    arrancar.reset()
    onClose()
  }

  const sinDrivers = elegida ? !elegida.virtio_disponible : false
  const puedeArrancar = Boolean(nombre && iso && index && clave) && !sinDrivers && !arrancar.isPending

  // La biblioteca trae también el virtio-win y cualquier ISO de Linux: acá solo
  // sirven los instaladores de Windows, pero el panel no puede saber cuál es
  // cuál sin montarlos, así que se listan todos menos el de drivers.
  const candidatos = (biblioteca.data?.isos || [])
    .filter((i) => i.filename !== biblioteca.data?.drivers_iso?.filename)

  return (
    <Dialog open={open} onClose={cerrar} fullWidth maxWidth="sm">
      <DialogTitle>{t('templates.build.title')}</DialogTitle>
      <DialogContent>
        <ErrorAlert error={error} onClose={() => setError(null)} />
        <Stack spacing={2} sx={{ mt: 1 }}>
          <Typography variant="body2" color="text.secondary">
            {t('templates.build.intro')}
          </Typography>

          {!biblioteca.data?.drivers_iso && (
            <Alert severity="error">{t('templates.build.noDrivers')}</Alert>
          )}

          <TextField select fullWidth label={t('templates.build.iso')} value={iso}
            onChange={(e) => setIso(e.target.value)}>
            {candidatos.map((i) => (
              <MenuItem key={i.filename} value={i.filename}>{i.filename}</MenuItem>
            ))}
          </TextField>

          {ediciones.isLoading && (
            <Box>
              <LinearProgress />
              <Typography variant="caption" color="text.secondary">
                {t('templates.build.reading')}
              </Typography>
            </Box>
          )}
          {ediciones.isError && <Alert severity="error">{errorMessage(ediciones.error)}</Alert>}

          {ediciones.data && (
            <TextField select fullWidth label={t('templates.build.edition')} value={index}
              helperText={t('templates.build.editionHint')}
              onChange={(e) => setIndex(e.target.value)}>
              {ediciones.data.map((e) => (
                <MenuItem key={e.index} value={String(e.index)}>{e.index} — {e.name}</MenuItem>
              ))}
            </TextField>
          )}

          {elegida && (
            <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
              <Chip size="small" variant="outlined" label={elegida.rama} />
              {elegida.virtio_dir && (
                <Chip size="small" variant="outlined" color={sinDrivers ? 'error' : 'default'}
                  label={`virtio ${elegida.virtio_dir}`} />
              )}
              {elegida.edition_id && <Chip size="small" variant="outlined" label={elegida.edition_id} />}
              {!elegida.probado && (
                <Chip size="small" color="warning" label={t('templates.build.untested')} />
              )}
            </Stack>
          )}

          {sinDrivers && <Alert severity="error">{t('templates.build.noVirtioForEdition')}</Alert>}
          {elegida && !elegida.probado && (
            <Alert severity="warning">{t('templates.build.untestedHint')}</Alert>
          )}

          {elegida && (
            <TextField fullWidth label={t('templates.build.key')} value={clave}
              helperText={elegida.gvlk ? t('templates.build.keyKnown') : t('templates.build.keyUnknown')}
              onChange={(e) => setClave(e.target.value)} />
          )}

          <TextField fullWidth label={t('templates.build.name')} value={nombre}
            helperText={t('templates.build.nameHint')}
            onChange={(e) => setNombre(e.target.value)} />

          <Grid container spacing={2}>
            <Grid size={{ xs: 12, sm: 4 }}>
              <TextField fullWidth type="number" label={t('templates.build.vcpus')} value={form.vcpus}
                onChange={(e) => setForm({ ...form, vcpus: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 4 }}>
              <TextField fullWidth type="number" label={t('templates.build.memory')} value={form.memory_mb}
                onChange={(e) => setForm({ ...form, memory_mb: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 4 }}>
              <TextField fullWidth type="number" label={t('templates.build.disk')} value={form.disk_gb}
                onChange={(e) => setForm({ ...form, disk_gb: e.target.value })} />
            </Grid>
          </Grid>

          <Box>
            <Typography variant="subtitle2">{t('templates.offeredIn')}</Typography>
            <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
              {t('templates.offeredInHint')}
            </Typography>
            <DondeSeOfrece
              enGratis={ofrecer.en_gratis} enPaga={ofrecer.en_paga}
              onChange={(campo, valor) => setOfrecer({ ...ofrecer, [campo]: valor })}
            />
          </Box>

          <Alert severity="info">{t('templates.build.whatHappens')}</Alert>
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={cerrar}>{t('common.actions.cancel')}</Button>
        <Button variant="contained" disabled={!puedeArrancar}
          onClick={() => { setError(null); arrancar.mutate() }}>
          {t('templates.build.start')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
