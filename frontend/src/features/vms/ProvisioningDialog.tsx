import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Dialog, DialogContent, DialogActions, Box, Stack, Typography, LinearProgress,
  Button, Step, StepLabel, Stepper, Alert, Fade
} from '@mui/material'
import CheckCircleIcon from '@mui/icons-material/CheckCircleOutlined'
import { vmsApi, type ProvisioningStatus } from '../../api/endpoints'
import { useProvisioningStore } from './provisioningStore'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'

/**
 * Diálogo de progreso del alta de una VM.
 *
 * Se monta en el AppShell y no en el asistente ni en el detalle: tiene que
 * sobrevivir a la navegación de `/vms/nueva` a `/vms/:id`, que ocurre en cuanto
 * el backend devuelve el id. Si viviera en cualquiera de las dos páginas, ese
 * salto lo desmontaría a mitad del aprovisionamiento.
 *
 * El piso del porcentaje viene del backend (`GET /vms/:id/provisioning`), que lo
 * deduce del estado real del dominio, del guest agent y de si la IP ya está
 * puesta adentro. Encima de ese piso el navegador agrega un relleno cosmético
 * (`CREEP_MS`) que nunca pasa el techo de la fase, así que jamás adelanta al
 * progreso real; y un trinquete que impide que la barra retroceda.
 *
 * Los plazos de los avisos («está tardando», «el agente no contesta») se cuentan
 * desde `job.startedAt`, que es cuando empezó la operación. Contarlos desde el
 * montaje del componente no sirve: este diálogo se monta con el AppShell y no se
 * desmonta nunca, así que mediría el tiempo que la sesión lleva abierta.
 */

const STEPS = ['vms.prov.steps.creating', 'vms.prov.steps.booting', 'vms.prov.steps.network', 'vms.prov.steps.ready']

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

/**
 * A partir de acá se avisa que está tardando más de lo normal.
 *
 * Depende de la familia de SO porque los tiempos reales no se parecen: una
 * Ubuntu llega a `lista` en ~25 s, y un Windows tarda varios minutos en levantar
 * el guest agent -- tanto, que el propio backend le da presupuestos de 540 s a la
 * reconciliación de red y credenciales. Con un único umbral de 5 minutos, media
 * alta de Windows normal terminaba mostrando un cartel de alarma.
 */
const SLOW_AFTER_MS: Record<string, number> = { windows: 10 * 60 * 1000, default: 4 * 60 * 1000 }

/**
 * Piso para avisar que el guest agent no contesta.
 *
 * Que no conteste durante el arranque es lo ESPERADO, no una anomalía: el agente
 * es un servicio del huésped y no existe hasta que el sistema levanta. Avisarlo
 * antes de este plazo es alarmar por el funcionamiento normal.
 */
const NO_AGENT_AFTER_MS = 3 * 60 * 1000

export function ProvisioningDialog () {
  const t = useT()
  const { job, creds, modalOpen, closeModal } = useProvisioningStore()
  const [slow, setSlow] = useState(false)

  // Se conoce recién cuando el POST responde; hasta entonces el umbral es el
  // corto, que es el correcto para el caso en que todavía no se sabe nada.
  const osFamily = creds?.osFamily ?? 'default'

  const vmId = job?.vmId ?? null
  const startedAt = job?.startedAt ?? null
  const esReinstall = job?.kind === 'reinstall'

  // El aviso de "está tardando" se reinicia con cada operación. Sin esto, y como
  // el diálogo vive montado en el AppShell y nunca se desmonta, `slow` quedaba en
  // true para siempre: la segunda VM de la sesión abría el diálogo ya con el
  // cartel de alarma puesto.
  useEffect(() => { setSlow(false) }, [startedAt])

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

  /**
   * Trinquete: la barra nunca retrocede.
   *
   * Windows reinicia solo durante su primer arranque, y en esa ventana el
   * dominio no está `running`, así que el backend informa la fase `detenida`
   * (15%). Sin esto la barra caía de 68% a 15% en medio de un alta que iba bien,
   * y el usuario veía retroceder el progreso de su propia VM.
   *
   * Va en un ref y no en un estado porque no tiene que provocar renders: el
   * intervalo de `now` ya redibuja una vez por segundo, y un `setState` durante
   * el render forzaría una segunda pasada por cada actualización.
   */
  const techo = useRef(0)
  useEffect(() => { techo.current = 0; setPhaseStart(Date.now()) }, [startedAt])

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

  // El plazo corre desde que empezó ESTA operación (`job.startedAt`), no desde
  // que se montó el componente. Al vivir en el AppShell, el montaje ocurre cuando
  // el usuario entra al panel: con la sesión abierta hace más de cinco minutos
  // -- o sea, casi siempre-- el `Math.max(0, ...)` daba 0 y el cartel de "está
  // tardando más de lo habitual" se encendía en el mismo instante en que se abría
  // el diálogo.
  useEffect(() => {
    if (!modalOpen || ready || startedAt === null) return
    const limite = SLOW_AFTER_MS[osFamily] ?? SLOW_AFTER_MS.default
    const t = setTimeout(() => setSlow(true), Math.max(0, limite - (Date.now() - startedAt)))
    return () => clearTimeout(t)
  }, [modalOpen, ready, startedAt, osFamily])

  if (!job) return null

  const floor = status?.percent ?? 8
  const cap = status ? CREEP_CAP[status.phase] : 25
  const creep = Math.min(1, (now - phaseStart) / CREEP_MS)
  const crudo = ready ? 100 : Math.round(Math.min(cap, floor + (cap - floor) * creep))
  const percent = Math.max(crudo, techo.current)
  techo.current = percent

  // Con `lista`, `STEP_OF` da 3, que es el índice del propio paso "Lista": MUI lo
  // pinta como ACTIVO, no como completado, así que el stepper nunca llegaba a
  // verse terminado. Pasando la longitud del array los cuatro quedan tildados.
  const activeStep = ready ? STEPS.length : (status ? STEP_OF[status.phase] : 0)
  const detail = vmId === null
    ? t('vms.prov.cloning')
    : (status?.detail ?? t('vms.prov.checking'))

  // En una reinstalación el primer paso no es "Creando": la VM ya existe y lo
  // que se está haciendo es reemplazarle el disco.
  const pasos = esReinstall ? ['vms.prov.steps.wiping', ...STEPS.slice(1)] : STEPS

  // El aviso de "sin agente" sólo tiene sentido pasado un plazo: durante el
  // arranque el agente no contesta porque todavía no existe, y decirlo de entrada
  // es alarmar por lo normal. `detenida` también viaja con `guest_agent: false`,
  // y ahí el cartel correcto es el de la VM apagada, no el del agente.
  const enFase = now - phaseStart
  const avisarSinAgente = status && !status.guest_agent &&
    status.phase !== 'detenida' && enFase > NO_AGENT_AFTER_MS

  // `pendiente` no se avisa: la reconciliación puede tardar varios minutos y
  // mientras corre no hay nada que reportar. Sólo se avisa cuando ya se sabe que
  // no salió bien.
  const credEstado = status?.credentials?.status
  const credProblema = credEstado === 'fallo' || credEstado === 'sin-agente'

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
                {ready
                  ? t('vms.prov.isReady', { name: job.vmName })
                  : t(esReinstall ? 'vms.prov.reinstalling' : 'vms.prov.creating', { name: job.vmName })}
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
            {pasos.map((clave) => <Step key={clave}><StepLabel>{t(clave)}</StepLabel></Step>)}
          </Stepper>

          {status?.phase === 'detenida' && (
            <Alert severity="warning">
              {t('vms.prov.stopped')}
            </Alert>
          )}

          {(slow || avisarSinAgente) && !ready && (
            <Alert severity="info">
              {avisarSinAgente ? t('vms.prov.noAgent') : t('vms.prov.slow')}
            </Alert>
          )}

          {/*
            El aviso que faltaba: la VM puede estar lista y la contraseña no haber
            llegado al huésped. Sin esto el usuario copiaba una clave que no
            existía y se enteraba al intentar entrar, cuando ya no había forma de
            recuperarla porque el panel no la guarda.
          */}
          {credProblema && (
            <Alert severity="warning">
              {t('vms.prov.credFailed')}
              {status?.credentials?.detail ? ` (${status.credentials.detail})` : ''}
            </Alert>
          )}

          {statusQuery.isError && (
            <Alert severity="warning">
              {t('vms.prov.statusFailed')}
            </Alert>
          )}
        </Stack>
      </DialogContent>

      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={closeModal}>{ready ? t('common.actions.close') : t('common.actions.hide')}</Button>
      </DialogActions>
    </Dialog>
  )
}
