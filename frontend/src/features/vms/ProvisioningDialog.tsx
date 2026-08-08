import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Dialog, DialogContent, DialogActions, Box, Stack, Typography, LinearProgress,
  Button, Step, StepLabel, Stepper, Alert, Fade
} from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircleOutlined'
import { vmsApi, type ProvisioningStatus } from '../../api/endpoints'
import { useProvisioningStore } from './provisioningStore'
import { qk } from '../../shared/queryKeys'

/**
 * Diálogo de progreso del alta de una VM.
 *
 * Se monta en el AppShell y no en el asistente ni en el detalle: tiene que
 * sobrevivir a la navegación de `/vms/nueva` a `/vms/:id`, que ocurre en cuanto
 * el backend devuelve el id. Si viviera en cualquiera de las dos páginas, ese
 * salto lo desmontaría a mitad del aprovisionamiento.
 *
 * El porcentaje viene del backend (`GET /vms/:id/provisioning`), que lo deduce
 * del estado real del dominio, del guest agent y de si la IP ya está puesta
 * adentro. No hay animación de relleno.
 */

const STEPS = ['Creando', 'Arrancando', 'Configurando red', 'Lista']

const STEP_OF: Record<ProvisioningStatus['phase'], number> = {
  creando: 0,
  arrancando: 1,
  configurando: 2,
  lista: 3,
  detenida: 1
}

/**
 * Techo del relleno cosmético de cada fase: hasta dónde puede avanzar la barra
 * por tiempo sin que el backend haya confirmado el paso a la fase siguiente.
 * Siempre queda por debajo del piso de la fase que viene, para que el relleno
 * no pueda adelantar al progreso real.
 */
const CREEP_CAP: Record<ProvisioningStatus['phase'], number> = {
  creando: 25,
  arrancando: 68,
  configurando: 95,
  lista: 100,
  detenida: 15
}

/** Cuánto tarda el relleno en llegar a su techo dentro de una fase. */
const CREEP_MS = 150_000

/** A partir de acá se avisa que está tardando más de lo normal. */
const SLOW_AFTER_MS = 5 * 60 * 1000

export function ProvisioningDialog () {
  const { job, modalOpen, closeModal } = useProvisioningStore()
  const [startedAt] = useState(() => Date.now())
  const [slow, setSlow] = useState(false)

  const vmId = job?.vmId ?? null

  const statusQuery = useQuery({
    // `vmId!` como en la línea de abajo: con `vmId` en null la consulta está
    // deshabilitada y la clave nunca se usa.
    queryKey: [...qk.vm(vmId!), 'provisioning'],
    queryFn: () => vmsApi.provisioning(vmId!),
    enabled: modalOpen && vmId !== null,
    // Se deja de consultar en cuanto la VM está lista: sin esto el diálogo
    // seguiría golpeando la API después de cerrarse solo.
    refetchInterval: (query) => (query.state.data?.ready ? false : 3000),
    retry: false
  })

  const status = statusQuery.data
  const ready = Boolean(status?.ready)

  // Relleno cosmético dentro de la fase actual. Va acá y no en el backend
  // porque el reloj del servidor no sirve para esto: `created_at` vuelve de
  // MariaDB en hora local etiquetada como UTC, y con el host en UTC-3 el
  // cálculo daba tres horas de más y la barra saltaba al techo al instante.
  // El navegador, en cambio, sabe exactamente desde cuándo está mirando.
  const [phaseStart, setPhaseStart] = useState(() => Date.now())
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => { setPhaseStart(Date.now()) }, [status?.phase])

  useEffect(() => {
    if (!modalOpen || ready) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [modalOpen, ready])

  // Cierre automático al terminar, con una pausa corta para que el usuario
  // alcance a ver el "lista" en vez de que el diálogo desaparezca de golpe.
  useEffect(() => {
    if (!ready || !modalOpen) return
    const t = setTimeout(closeModal, 1800)
    return () => clearTimeout(t)
  }, [ready, modalOpen, closeModal])

  useEffect(() => {
    if (!modalOpen || ready) return
    const t = setTimeout(() => setSlow(true), Math.max(0, SLOW_AFTER_MS - (Date.now() - startedAt)))
    return () => clearTimeout(t)
  }, [modalOpen, ready, startedAt])

  if (!job) return null

  const floor = status?.percent ?? 8
  const cap = status ? CREEP_CAP[status.phase] : 25
  const creep = Math.min(1, (now - phaseStart) / CREEP_MS)
  const percent = ready ? 100 : Math.round(Math.min(cap, floor + (cap - floor) * creep))
  const activeStep = status ? STEP_OF[status.phase] : 0
  const detail = vmId === null
    ? 'Clonando el disco desde la plantilla y generando la configuración'
    : (status?.detail ?? 'Consultando el estado…')

  return (
    <Dialog
      open={modalOpen}
      // Se puede cerrar en cualquier momento: cerrar el diálogo NO cancela el
      // alta, que sigue su curso en el servidor.
      onClose={closeModal}
      maxWidth="sm"
      fullWidth
    >
      <DialogContent sx={{ pt: 3 }}>
        <Stack spacing={2.5}>
          <Stack direction="row" spacing={1.5} alignItems="center">
            {ready && (
              <Fade in>
                <CheckCircleIcon color="success" />
              </Fade>
            )}
            <Box>
              <Typography variant="h6" fontWeight={600}>
                {ready ? `${job.vmName} está lista` : `Creando ${job.vmName}`}
              </Typography>
              <Typography variant="body2" color="text.secondary">{detail}</Typography>
            </Box>
          </Stack>

          <Box>
            <LinearProgress
              variant={vmId === null ? 'indeterminate' : 'determinate'}
              value={percent}
              color={ready ? 'success' : 'primary'}
              sx={{ height: 8, borderRadius: 4 }}
            />
            {vmId !== null && (
              <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, display: 'block' }}>
                {percent}%
              </Typography>
            )}
          </Box>

          <Stepper activeStep={activeStep} alternativeLabel sx={{ '& .MuiStepLabel-label': { fontSize: 12 } }}>
            {STEPS.map((label) => <Step key={label}><StepLabel>{label}</StepLabel></Step>)}
          </Stepper>

          {status?.phase === 'detenida' && (
            <Alert severity="warning">
              La VM figura apagada. Podés encenderla desde la página de la máquina.
            </Alert>
          )}

          {slow && !ready && (
            <Alert severity="info">
              {status && !status.guest_agent
                ? `Esta VM no responde por el qemu-guest-agent, así que el panel no puede
                   confirmar por su cuenta cuándo terminó de arrancar. Probá entrar por la
                   consola para ver cómo viene.`
                : `Está tardando más de lo habitual. El aprovisionamiento sigue en curso en el
                   servidor: podés cerrar este diálogo y seguir usando el panel.`}
            </Alert>
          )}

          {statusQuery.isError && (
            <Alert severity="warning">
              No se pudo consultar el progreso. La VM se está creando igual; revisá su página en un momento.
            </Alert>
          )}
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={closeModal}>{ready ? 'Cerrar' : 'Ocultar'}</Button>
      </DialogActions>
    </Dialog>
  )
}
