import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControl, FormControlLabel, MenuItem, Radio, RadioGroup, Stack, TextField, Typography
} from '@mui/material'
import { hostApi, vmsApi, type Vm } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'

/**
 * Montar o expulsar el ISO de arranque.
 *
 * Un solo camino para las dos operaciones: lo que cambia es si hay algo montado.
 * Y en las dos se pregunta lo mismo -- cuándo aplicar el cambio -- porque en las
 * dos la respuesta es la misma: recién en el próximo arranque.
 */
export function IsoMountDialog ({ vm, open, onClose, onDone }: {
  vm: Vm
  open: boolean
  onClose: () => void
  onDone: (mensaje: string) => void
}) {
  const t = useT()
  const qc = useQueryClient()

  const montado = vm.mounted_iso
  const corriendo = (vm.live_state || vm.last_known_state) === 'running'
  // Sin plantilla de origen: es la que lleva la segunda unidad con los drivers.
  const esVacia = !vm.template

  const [seleccion, setSeleccion] = useState('')
  const [reiniciar, setReiniciar] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Se reinicia el formulario en cada apertura: arrastrar la elección de la vez
  // anterior haría que un segundo montaje salga con el ISO equivocado.
  useEffect(() => {
    if (!open) return
    setSeleccion('')
    setError(null)
    setReiniciar(false)
  }, [open])

  const isos = useQuery({
    queryKey: qk.hostIsos,
    queryFn: () => hostApi.isos(),
    enabled: open && !montado
  })

  const accion = useMutation({
    mutationFn: () => montado
      ? vmsApi.ejectIso(vm.id, reiniciar)
      : vmsApi.mountIso(vm.id, seleccion, reiniciar),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.vm(vm.id) })
      qc.invalidateQueries({ queryKey: qk.vms })
      onDone(montado ? t('vms.toast.isoEjected') : t('vms.toast.isoMounted'))
    },
    onError: (e) => setError(errorMessage(e))
  })

  const puedeConfirmar = montado ? true : Boolean(seleccion)

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{montado ? t('vms.iso.ejectTitle') : t('vms.iso.mountTitle')}</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ mt: 0.5 }}>
          {error && <Alert severity="error" onClose={() => setError(null)}>{error}</Alert>}

          {montado
            ? <Typography variant="body2">{t('vms.iso.ejectBody', { name: montado })}</Typography>
            : (
              <>
                {isos.isFetching && <CircularProgress size={20} />}
                {isos.data && isos.data.isos.length === 0 && (
                  <Alert severity="info">{t('vms.iso.emptyLibrary', { path: isos.data.isos_path })}</Alert>
                )}
                {isos.data && isos.data.isos.length > 0 && (
                  <TextField
                    select fullWidth size="small"
                    label={t('vms.iso.selectLabel')}
                    helperText={t('vms.iso.selectHint', { path: isos.data.isos_path })}
                    value={seleccion}
                    onChange={(e) => setSeleccion(e.target.value)}
                  >
                    {isos.data.isos.map((i) => (
                      <MenuItem key={i.filename} value={i.filename}>
                        {i.filename} · {(i.size_bytes / 1024 ** 3).toFixed(1)} GB
                      </MenuItem>
                    ))}
                  </TextField>
                )}

                {/* Qué archivo de drivers se le montó, con nombre y ruta. En una
                    VM vacía el disco es virtio y un instalador de Windows no lo
                    ve sin estos drivers, así que si NO hay ninguno hay que
                    decirlo antes de que la persona arranque el instalador y se
                    encuentre con «no se encontraron unidades». */}
                {esVacia && isos.data && (
                  isos.data.drivers_iso
                    ? (
                      <Alert severity="info">
                        {t('vms.iso.driversMounted', { name: isos.data.drivers_iso.filename })}
                        <Box component="code" sx={{ display: 'block', mt: 0.5, fontSize: 12, wordBreak: 'break-all' }}>
                          {isos.data.drivers_iso.path}
                        </Box>
                      </Alert>
                      )
                    : <Alert severity="warning">{t('vms.iso.driversMissing', { path: isos.data.isos_path })}</Alert>
                )}
              </>
              )}

          {/* Cuándo se aplica. Con la VM apagada no hay nada que preguntar: el
              próximo encendido ya arranca con el cambio. */}
          {corriendo
            ? (
              <FormControl>
                <Typography variant="subtitle2" gutterBottom>{t('vms.iso.whenTitle')}</Typography>
                <RadioGroup
                  value={reiniciar ? 'now' : 'later'}
                  onChange={(e) => setReiniciar(e.target.value === 'now')}
                >
                  <FormControlLabel value="now" control={<Radio />} label={t('vms.iso.restartNow')} />
                  <FormControlLabel value="later" control={<Radio />} label={t('vms.iso.restartLater')} />
                </RadioGroup>
                {/* La trampa que hay que decir en voz alta: el botón «Reiniciar»
                    de la barra es un reset dentro del mismo proceso QEMU y NO
                    relee la configuración, así que no aplica nada. */}
                <Alert severity="warning" sx={{ mt: 1 }}>{t('vms.iso.restartWarning')}</Alert>
              </FormControl>
              )
            : <Alert severity="info">{t('vms.iso.stoppedHint')}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.actions.cancel')}</Button>
        <Button
          variant="contained"
          color={montado ? 'warning' : 'primary'}
          disabled={!puedeConfirmar || accion.isPending}
          onClick={() => accion.mutate()}
        >
          {accion.isPending
            ? t('common.state.applying')
            : montado ? t('vms.actions.ejectIso') : t('vms.actions.mountIso')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
