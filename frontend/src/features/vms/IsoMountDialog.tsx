import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle,
  Divider, FormControl, FormControlLabel, MenuItem, Radio, RadioGroup, Stack, Switch,
  TextField, Typography
} from '@mui/material'
import { hostApi, vmsApi, type Vm } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'

/**
 * Montar o expulsar el ISO de arranque, y el CD de complementos.
 *
 * Un solo camino para montar y expulsar: lo que cambia es si hay algo montado.
 *
 * ------------------------------------------------------------------------
 * DOS BANDEJAS, Y SON INDEPENDIENTES
 * ------------------------------------------------------------------------
 *
 *   El ISO de arranque       lo que se instala, o lo que se quiere leer.
 *   Los complementos         virtio-win: los drivers de disco y red, el
 *                            `qemu-guest-agent` y el `spice-vdagent`.
 *
 * Van separados porque el caso normal al instalar Windows es tener los dos
 * puestos a la vez —el instalador no ve el disco virtio sin esos drivers—, y
 * porque en una máquina ya andando uno quiere los complementos <em>solos</em>,
 * sin ningún instalador. Con un solo selector eso no se puede pedir.
 *
 * ------------------------------------------------------------------------
 * EN CALIENTE, Y HASTA DÓNDE
 * ------------------------------------------------------------------------
 *
 * Cambiar el contenido de la bandeja entra en la VM encendida: es
 * `virsh change-media --live`. Lo que NO entra en caliente es <em>arrancar</em>
 * de ese ISO —un sistema ya arrancado no cambia de dónde arrancó— ni agregar la
 * unidad de complementos, que es cambiar el XML. Los dos casos se dicen acá
 * adentro en vez de dejar a alguien buscando un CD que todavía no está.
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
  const [avisoAdditions, setAvisoAdditions] = useState<string | null>(null)

  // Se reinicia el formulario en cada apertura: arrastrar la elección de la vez
  // anterior haría que un segundo montaje salga con el ISO equivocado.
  useEffect(() => {
    if (!open) return
    setSeleccion('')
    setError(null)
    setReiniciar(false)
    setAvisoAdditions(null)
  }, [open])

  // Se pide SIEMPRE que el diálogo esté abierto, también con un ISO montado: la
  // tarjeta de complementos necesita saber si hay un virtio-win en la biblioteca
  // para poder decir que falta en vez de fallar al apretar.
  const isos = useQuery({
    queryKey: qk.hostIsos,
    queryFn: () => hostApi.isos(),
    enabled: open
  })

  const additions = useMutation({
    mutationFn: (activo: boolean) => vmsApi.setAdditions(vm.id, activo),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: qk.vm(vm.id) })
      qc.invalidateQueries({ queryKey: qk.vms })
      setAvisoAdditions(r.requiere_reinicio
        ? 'Listo, pero el huésped lo va a ver recién al apagar y encender: agregar una unidad no entra en caliente.'
        : null)
    },
    onError: (e) => setError(errorMessage(e))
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

          {/* --- Complementos del huésped ---------------------------------
              Su propia sección y su propio interruptor, aparte del selector de
              arriba: se pueden montar SOLOS, sin ningún ISO de instalación, que
              es lo que uno quiere en una máquina ya andando a la que le faltan
              el guest agent y el `spice-vdagent`. */}
          <Divider />
          <Box>
            <FormControlLabel
              control={
                <Switch
                  checked={Boolean(vm.additions_montadas)}
                  disabled={additions.isPending || !vm.xml_gestionado_por_panel || !isos.data?.drivers_iso}
                  onChange={(e) => additions.mutate(e.target.checked)}
                />
              }
              label={<Typography variant="subtitle2">Montar los complementos del huésped</Typography>}
            />
            <Typography variant="body2" color="text.secondary">
              El CD <b>virtio-win</b>: los drivers de disco y red, el agente de
              invitado y <code>spice-vdagent</code>. Sin ellos un Windows anda con
              drivers genéricos, el panel no puede mirar adentro y la consola no
              reencuadra —que en el teléfono es lo que hace usable la máquina.
            </Typography>
            {!isos.data?.drivers_iso && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                No hay ningún <code>virtio-win</code> en la biblioteca. Dejá uno en
                la carpeta de ISOs y volvé a entrar.
              </Alert>
            )}
            {!vm.xml_gestionado_por_panel && (
              <Alert severity="info" sx={{ mt: 1 }}>
                El XML de esta máquina no lo escribe el panel, así que no se le
                puede agregar una unidad. Montá el <code>virtio-win</code> como ISO
                común con el selector de arriba: eso sí entra en caliente.
              </Alert>
            )}
            {avisoAdditions && (
              <Alert severity="info" sx={{ mt: 1 }} onClose={() => setAvisoAdditions(null)}>
                {avisoAdditions}
              </Alert>
            )}
          </Box>

          <Divider />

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

          {/* Lo que se pierde en una máquina importada, dicho antes y no
              después: el ISO entra, pero el panel no le fija el orden de
              arranque —eso reescribiría un XML que no es suyo—, así que para
              arrancar DEL ISO hay que entrar al menú de arranque del huésped. */}
          {!vm.xml_gestionado_por_panel && !montado && (
            <Alert severity="info">
              El ISO se va a montar, pero el panel <b>no le fija el orden de
              arranque</b> a esta máquina. Para arrancar del ISO, entrá al menú de
              arranque del huésped (F12 o Esc apenas enciende).
            </Alert>
          )}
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
