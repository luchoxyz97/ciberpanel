import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Stack, TextField,
  Typography, Alert, Box, Divider, Grid2 as Grid, CircularProgress, Table,
  TableBody, TableCell, TableRow, FormControlLabel, Switch
} from '@mui/material'
import { vmsApi, hostApi, type Vm, type EditPreview } from '../../api/endpoints'
import { useDebounced } from '../../shared/useDebounced'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'
import { useFormato } from '../../i18n/format'
import { Trans } from '../../i18n/Trans'

/**
 * Edición de una VM ya creada: recursos y nombre.
 *
 * Es pantalla de ADMINISTRACIÓN, no del cliente del ciber. Acá el tamaño se
 * escribe a mano —tres números— y no se elige de un catálogo: el catálogo de
 * planes se fue con el panel de hosting, y el tamaño de una sesión del ciber lo
 * fija su clase de servicio, no este diálogo.
 *
 * Dos decisiones que explican cómo está armado y que sobrevivieron a la poda:
 *
 * - **Todo se previsualiza en el servidor antes de aplicar.** Calcular acá si el
 *   cambio entra obligaría a duplicar reglas del backend, que es exactamente
 *   donde una copia se desincroniza.
 * - **El botón de confirmar depende de `aplicable`**, no de validaciones
 *   locales. Si el servidor dice que no se puede, el diálogo muestra por qué en
 *   vez de dejar intentar y fallar.
 */
export function EditVmDialog ({ vm, open, onClose, onDone }: {
  vm: Vm
  open: boolean
  onClose: () => void
  onDone: (mensaje: string) => void
}) {
  const t = useT()
  const { fecha } = useFormato()
  const [error, setError] = useState<string | null>(null)
  const [motivoSinCargo, setMotivoSinCargo] = useState('')
  const [avisoSinCargo, setAvisoSinCargo] = useState<string | null>(null)
  const [form, setForm] = useState({
    vcpus: String(vm.vcpus),
    memory_mb: String(vm.memory_mb),
    disk_gb: String(vm.disk_gb),
    name: vm.name
  })

  // Al reabrir, el formulario vuelve a partir del estado real de la VM: si no,
  // conservaría lo que se tipeó en una edición que se canceló.
  useEffect(() => {
    if (!open) return
    setError(null)
    setForm({
      vcpus: String(vm.vcpus),
      memory_mb: String(vm.memory_mb),
      disk_gb: String(vm.disk_gb),
      name: vm.name
    })
  }, [open, vm])

  const capacity = useQuery({ queryKey: qk.hostCapacity, queryFn: hostApi.capacity, enabled: open })

  /**
   * Al editar, contra el host se mide el DELTA y no el tamaño final: los
   * recursos que la VM ya tiene están contados en lo comprometido, así que
   * pedirlos de nuevo los cobraría dos veces —una VM de 8 vCPU a la que se le
   * suma 1 aparecería pidiendo 9—. Es la misma cuenta que hace el backend.
   *
   * Achicar pasa siempre y sin caso especial: un delta negativo cumple la
   * comparación solo.
   */
  const libre = capacity.data?.disponible ?? null

  /** Lo que se le manda al servidor: solo lo que de verdad cambia. */
  function patch (): Record<string, unknown> {
    const p: Record<string, unknown> = {}
    if (Number(form.vcpus) !== vm.vcpus) p.vcpus = Number(form.vcpus)
    if (Number(form.memory_mb) !== vm.memory_mb) p.memory_mb = Number(form.memory_mb)
    if (Number(form.disk_gb) !== vm.disk_gb) p.disk_gb = Number(form.disk_gb)
    if (form.name !== vm.name) p.name = form.name
    return p
  }

  const cambios = patch()
  const hayCambios = Object.keys(cambios).length > 0

  // La previsualización se pide con cada cambio del formulario. Es barata
  // (ninguna escritura) y es lo que hace que el usuario vea el resultado ANTES
  // de confirmar, no después.
  //
  // Pero con retardo: sin él, el nombre —que se escribe letra por letra— metía
  // una `queryKey` nueva por tecla, y con ella un POST por tecla. 300 ms es lo
  // que tarda una pausa entre palabras: quien termina de escribir ve el
  // resultado igual de rápido, y quien está en la mitad no dispara nada.
  const cambiosJson = useDebounced(JSON.stringify(cambios), 300)

  const preview = useQuery<EditPreview>({
    queryKey: [...qk.vm(vm.id), 'edit-preview', cambiosJson],
    queryFn: () => vmsApi.editPreview(vm.id, JSON.parse(cambiosJson)),
    enabled: open && cambiosJson !== '{}',
    staleTime: 30_000
  })

  /**
   * «Sin cargo»: congelar el vencimiento de la sesión, sin borrarlo.
   *
   * Va aparte de `guardar` y se aplica en el acto, sin pasar por la
   * previsualización ni por «Aplicar». No es una inconsistencia: los otros
   * cambios necesitan la VM apagada y tocan hierro; esto es una marca en una
   * fila, se puede hacer con la máquina encendida y con alguien usándola —que es
   * justamente cuando hace falta.
   */
  const sinCargo = useMutation({
    mutationFn: (activo: boolean) =>
      vmsApi.sinCargo(vm.sesion!.id, { activo, motivo: activo ? (motivoSinCargo || 'Concedido desde el panel') : undefined }),
    onSuccess: (r) => {
      setAvisoSinCargo(!r.sin_cargo && r.ya_vencida
        ? 'Le quitaste el beneficio y la fecha guardada ya pasó: la máquina se apaga en el próximo barrido, que es menos de un minuto.'
        : null)
      onDone(r.sin_cargo ? 'La máquina ya no vence' : 'Volvió a correr el reloj')
    },
    onError: (e) => setError(errorMessage(e, 'No se pudo cambiar'))
  })

  const guardar = useMutation({
    mutationFn: () => vmsApi.resize(vm.id, cambios),
    onSuccess: () => onDone(t('vms.edit.toastUpdated')),
    onError: (e) => setError(errorMessage(e, t('vms.edit.applyFailed')))
  })

  const p = preview.data
  const puedeGuardar = hayCambios && Boolean(p?.aplicable) && !guardar.isPending

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('vms.edit.title', { name: vm.name })}</DialogTitle>
      <DialogContent dividers>
        <ErrorAlert error={error} onClose={() => setError(null)} />

        {vm.last_known_state !== 'shut off' && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            <Trans k="vms.edit.mustBeOffHelp" c={{ b: <b /> }} v={{ state: t('vms.edit.mustBeOff') }} />
          </Alert>
        )}

        <Stack spacing={3}>
          <Box>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('common.form.name')}</Typography>
            <TextField fullWidth size="small" value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              helperText={t('vms.edit.nameHint')} />
          </Box>

          <Box>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('common.size')}</Typography>
            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 4 }}>
                <TextField fullWidth size="small" type="number" label={t('vms.detail.vcpus')} value={form.vcpus}
                  error={libre !== null && Number(form.vcpus) - vm.vcpus > libre.vcpus}
                  helperText={libre && Number(form.vcpus) - vm.vcpus > libre.vcpus
                    ? t('vms.wizard.max', { value: vm.vcpus + libre.vcpus })
                    : ' '}
                  onChange={(e) => setForm({ ...form, vcpus: e.target.value })} />
              </Grid>
              <Grid size={{ xs: 12, sm: 4 }}>
                <TextField fullWidth size="small" type="number" label={t('vms.wizard.memoryMb')} value={form.memory_mb}
                  error={libre !== null && Number(form.memory_mb) - vm.memory_mb > libre.memory_mb}
                  helperText={libre && Number(form.memory_mb) - vm.memory_mb > libre.memory_mb
                    ? t('vms.wizard.max', { value: vm.memory_mb + libre.memory_mb })
                    : ' '}
                  onChange={(e) => setForm({ ...form, memory_mb: e.target.value })} />
              </Grid>
              <Grid size={{ xs: 12, sm: 4 }}>
                <TextField fullWidth size="small" type="number" label={t('vms.wizard.diskGb')} value={form.disk_gb}
                  error={libre !== null && Number(form.disk_gb) - vm.disk_gb > libre.disk_gb}
                  helperText={libre && Number(form.disk_gb) - vm.disk_gb > libre.disk_gb
                    ? t('vms.wizard.max', { value: vm.disk_gb + libre.disk_gb })
                    : t('vms.edit.onlyGrows')}
                  onChange={(e) => setForm({ ...form, disk_gb: e.target.value })} />
              </Grid>
            </Grid>
          </Box>
          {/* --- Sin cargo ------------------------------------------------
              Sólo si la máquina es de una sesión: las de trabajo no tienen
              reloj, y ofrecer congelar algo que no corre es ofrecer nada.

              Se aplica en el acto y con la VM encendida, a diferencia del resto
              de este diálogo. Es a propósito: el momento en que uno quiere
              regalar tiempo es mientras la persona está usando la máquina. */}
          {vm.sesion && (
            <Box>
              <Divider sx={{ mb: 2 }} />
              <FormControlLabel
                control={
                  <Switch
                    checked={vm.sesion.sin_cargo}
                    disabled={sinCargo.isPending}
                    onChange={(e) => sinCargo.mutate(e.target.checked)}
                  />
                }
                label={<Typography variant="subtitle2">Sin cargo (no vence)</Typography>}
              />
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                Congela el vencimiento <b>sin borrarlo</b>. Mientras esté puesto la
                máquina no se apaga sola; al sacarlo vuelve la fecha real y todo
                sigue como si el beneficio no hubiera existido.
                {vm.sesion.vence_at && (
                  <> Vence el <b>{fecha(vm.sesion.vence_at)}</b>{vm.sesion.sin_cargo ? ' — hoy congelado.' : '.'}</>
                )}
              </Typography>
              {vm.sesion.sin_cargo && vm.sesion.sin_cargo_motivo && (
                <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 0.5 }}>
                  Motivo: {vm.sesion.sin_cargo_motivo}
                </Typography>
              )}
              {/* El motivo se pide ANTES de prender, no después: una vez puesto,
                  el interruptor ya no lo pide y quedaría sin explicación. */}
              {!vm.sesion.sin_cargo && (
                <TextField
                  fullWidth size="small" sx={{ mt: 1.5 }} label="Motivo"
                  value={motivoSinCargo}
                  helperText="Queda en la bitácora. En dos meses es la única respuesta a «¿por qué esta cuenta no vencía?»."
                  onChange={(e) => setMotivoSinCargo(e.target.value)}
                />
              )}
              {avisoSinCargo && (
                <Alert severity="warning" sx={{ mt: 1.5 }} onClose={() => setAvisoSinCargo(null)}>
                  {avisoSinCargo}
                </Alert>
              )}
            </Box>
          )}
        </Stack>

        {/* --- Qué va a pasar --------------------------------------------- */}
        {hayCambios && (
          <>
            <Divider sx={{ my: 2 }} />
            {preview.isFetching && <CircularProgress size={18} />}
            {p && (
              <Stack spacing={1.5}>
                {p.problemas.map((m) => <Alert key={m} severity="error">{m}</Alert>)}
                {p.avisos.map((m) => <Alert key={m} severity="warning">{m}</Alert>)}

                <Typography variant="subtitle2">{t('vms.edit.onApply')}</Typography>
                {/* La tabla scrollea sola: esto también se toca desde el
                    teléfono, y el renglón del tamaño no entra en 360 px. */}
                <Box sx={{ overflowX: 'auto' }}>
                  <Table size="small">
                    <TableBody>
                      <TableRow>
                        <TableCell>{t('common.size')}</TableCell>
                        <TableCell sx={{ whiteSpace: 'nowrap' }}>
                          {p.recursos.vcpus} vCPU · {p.recursos.memory_mb} MB · {p.recursos.disk_gb} GB
                        </TableCell>
                      </TableRow>
                      {p.renombra && (
                        <TableRow>
                          <TableCell>{t('common.form.name')}</TableCell>
                          <TableCell><code>{p.renombra.de}</code> → <code>{p.renombra.a}</code></TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </Box>
              </Stack>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={guardar.isPending}>{t('common.actions.cancel')}</Button>
        <Button variant="contained" disabled={!puedeGuardar} onClick={() => { setError(null); guardar.mutate() }}>
          {guardar.isPending ? t('common.state.applying') : t('common.actions.apply')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
