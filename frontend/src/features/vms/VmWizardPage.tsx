import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  Box, Typography, Card, CardContent, CardActionArea, Button, Grid2 as Grid, TextField,
  MenuItem, Stack, Alert, Checkbox, FormControlLabel, Chip, Divider, Collapse, Switch
} from '@mui/material'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ExpandLessIcon from '@mui/icons-material/ExpandLess'
import {
  templatesApi, networkApi, hostApi, vmsApi, usersApi, ipPoolApi, plansApi, billingApi, MAX_PAGE_LIMIT,
  type OsTemplate
} from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { CtaPresupuesto } from '../../shared/CtaPresupuesto'
import { useProvisioningStore } from './provisioningStore'
import { CATALOGO_STALE_MS } from '../../app/queryClient'
import { qk } from '../../shared/queryKeys'
import { useOperationMode } from '../../shared/useOperationMode'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { gb } from '../../shared/format'
import { useUnidadDePrecio } from '../../shared/useUnidadDePrecio'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

/** Presets de recursos: la mayoría de los usuarios no quiere pensar números. */
const PRESETS = [
  { key: 'vms.wizard.presetBasic', vcpus: 1, memory_mb: 2048, disk_gb: 20 },
  { key: 'vms.wizard.presetStandard', vcpus: 2, memory_mb: 4096, disk_gb: 40 },
  { key: 'vms.wizard.presetAdvanced', vcpus: 4, memory_mb: 8192, disk_gb: 80 },
  { key: 'vms.wizard.presetHigh', vcpus: 8, memory_mb: 16384, disk_gb: 160 }
]

const OS_ICON: Record<string, string> = {
  ubuntu: '🟠', debian: '🔴', almalinux: '🔵', win2k22: '🪟', win10: '🪟'
}


/**
 * La referencia en otra cadencia, debajo del precio grande.
 *
 * Era un «por minuto» fijo. Ahora la escala grande la elige quien vende
 * (`billing_settings.price_unit`) y ésta muestra las otras dos que sirven para
 * saber si algo es caro: nadie compra por minuto sin querer saber cuánto sale
 * el mes.
 */
function Equivalencia ({ hourly }: { hourly: number }) {
  const { equivalencia } = useUnidadDePrecio()
  return (
    <Typography variant="caption" color="text.secondary" display="block">
      {equivalencia(hourly)}
    </Typography>
  )
}

/** Título de sección del formulario, al estilo de la consola de Google Cloud. */
function Section ({ title, children }: { title: string, children: React.ReactNode }) {
  return (
    <Box sx={{ mb: 4 }}>
      <Typography variant="subtitle1" fontWeight={500} sx={{ mb: 2 }}>{title}</Typography>
      {children}
    </Box>
  )
}

export function VmWizardPage () {
  const t = useT()
  const { precio, precioConMoneda, etiqueta, equivalencia } = useUnidadDePrecio()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const user = useAuthStore((s) => s.user)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const provisioning = useProvisioningStore()
  const { conMoneda, credito } = useFormato()

  // Elegir una IP puntual del pool es atribución de administrador; el usuario
  // común recibe la primera libre automáticamente (lo resuelve el backend).
  const canChooseIp = hasPermission('ippool.read')
  const canAssignOwner = hasPermission('vms.update.all')
  // Salirse del catálogo es atribución de quien lo administra: el precio de una
  // VM a medida no sale de un plan sino de los precios por unidad. El backend
  // lo vuelve a comprobar, esto solo evita mostrar un camino que va a fallar.
  const canCustom = hasPermission('plans.manage')
  // Mismo permiso que salirse del catálogo, por el mismo criterio: una VM vacía
  // se entrega apagada, sin sistema operativo y sin credenciales, así que no es
  // un producto que un usuario pueda usar solo.
  const canBlank = hasPermission('plans.manage')

  // `custom` es explícito y no se deduce de `plan_id === ''`: si se dedujera,
  // el estado inicial (sin plan elegido todavía) se leería como "a medida" y el
  // formulario mostraría los campos de recursos apenas se abre.
  const [advanced, setAdvanced] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // El consentimiento para exceptuar la regla de cuentas de prueba. Fuera de
  // `form` porque no describe la VM que se pide, sino lo que confirma quien la
  // crea.
  const [excepcionTrial, setExcepcionTrial] = useState(false)
  const [form, setForm] = useState({
    name: '', template_id: '', blank: false, plan_id: '', custom: false, billing_exempt: false,
    vcpus: 2, memory_mb: 4096, disk_gb: 40,
    // Sin tildar = IP privada con NAT compartida, el modo por defecto.
    public_ip: false, ip_pool_id: '', ssh_public_key: '', owner_user_id: ''
  })

  // Un consentimiento pegado entre dos dueños es una excepción que nadie dio
  // para ESA persona: cambiar de dueño, o soltar la IP pública, lo destildan.
  useEffect(() => { setExcepcionTrial(false) }, [form.owner_user_id, form.public_ip])

  const templates = useQuery({ queryKey: qk.templates, queryFn: templatesApi.list, staleTime: CATALOGO_STALE_MS })
  const plans = useQuery({ queryKey: qk.plans, queryFn: plansApi.list, staleTime: CATALOGO_STALE_MS })
  // `/network/options` y no `/network/bridges`: aquel exige
  // `network.bridges.read`, un permiso de infraestructura que el rol Usuario no
  // tiene, así que la query devolvía 403, `bridges.data` quedaba undefined y la
  // sección Red se renderizaba vacía. Ese era el bug de "opciones en blanco".
  const netOptions = useQuery({ queryKey: qk.networkOptions, queryFn: networkApi.options, staleTime: CATALOGO_STALE_MS })
  // Cuánto hierro le queda al servidor. NO se cachea con `CATALOGO_STALE_MS`
  // como los planes: esto cambia cada vez que alguien crea o borra una VM, y un
  // dato viejo acá ofrece un plan que el backend ya no puede dar.
  const capacity = useQuery({ queryKey: qk.hostCapacity, queryFn: hostApi.capacity })
  // El mismo saldo que muestra la barra superior y el panel de inicio, bajo la
  // misma clave: son el mismo `BillingSummary` del mismo usuario.
  const summary = useQuery({ queryKey: qk.billingMe, queryFn: billingApi.me, enabled: Boolean(user) })
  const settings = useQuery({ queryKey: qk.billingSettings, queryFn: billingApi.settings, staleTime: CATALOGO_STALE_MS })
  const freeIps = useQuery({ queryKey: qk.ipPool('free'), queryFn: () => ipPoolApi.list('free'), enabled: canChooseIp })
  const users = useQuery({ queryKey: qk.users, queryFn: () => usersApi.list({ limit: MAX_PAGE_LIMIT }), enabled: canAssignOwner })

  const createMutation = useMutation({
    // El diálogo de progreso se abre ANTES de tener el id: el alta tarda unos
    // segundos y dejar el botón "cargando" sin más no cuenta lo que pasa.
    onMutate: () => provisioning.start(form.name),
    mutationFn: () => vmsApi.create({
      name: form.name,
      // Una u otra: el backend rechaza las dos juntas y también ninguna.
      ...(form.blank ? { blank: true } : { template_id: Number(form.template_id) }),
      // Con plan, los recursos NO se mandan: los pone el servidor desde el plan.
      // Mandarlos igual abriría la puerta a pedir un plan barato con recursos
      // de uno caro.
      ...(form.custom
        ? { vcpus: form.vcpus, memory_mb: form.memory_mb, disk_gb: form.disk_gb }
        : { plan_id: Number(form.plan_id) }),
      billing_exempt: form.billing_exempt || undefined,
      // Un booleano y no un id de bridge: el backend resuelve el bridge a partir
      // del modo pedido. El usuario no conoce -ni tiene por qué- la topología.
      public_ip: form.public_ip,
      // Solo cuando de verdad hace falta: mandarlo siempre convertiría la
      // excepción explícita en una implícita de hecho.
      override_trial_ip: requiereExcepcionTrial && excepcionTrial ? true : undefined,
      ip_pool_id: form.public_ip && form.ip_pool_id ? Number(form.ip_pool_id) : undefined,
      ssh_public_key: form.ssh_public_key || undefined,
      owner_user_id: form.owner_user_id ? Number(form.owner_user_id) : undefined
    }),
    onSuccess: (vm) => {
      qc.invalidateQueries({ queryKey: qk.vms })
      // La VM nueva ya consume hierro: sin esto, volver al asistente dentro de
      // los 30 s del `staleTime` ofrecería planes contra la capacidad de antes.
      qc.invalidateQueries({ queryKey: qk.hostCapacity })

      // Una VM vacía no aprovisiona NADA: no se clona un disco, no se genera un
      // seed y no arranca. Ya está lista —apagada— cuando el POST vuelve.
      //
      // Por eso se cierra el diálogo en vez de adjuntarle un trabajo: el
      // «Creando…» se quedaba girando contra un proceso que no existe, esperando
      // un guest agent de un sistema operativo que nadie instaló todavía. Y sin
      // adjuntar credenciales desaparece de paso el cartel de «guardá esta
      // contraseña ahora», que anunciaba una contraseña que no existe.
      if (!vm.template) {
        provisioning.clear()
        navigate(`/vms/${vm.id}`, { replace: true })
        return
      }

      provisioning.attach({
        vmId: vm.id,
        vmName: vm.name,
        osFamily: vm.template?.os_family || 'unknown',
        password: vm.initial_password,
        username: vm.initial_user || 'vpscp',
        // Sin IP pública el cartel muestra la privada como dato informativo,
        // pero NO arma un comando de acceso contra ella: no es alcanzable desde
        // ningún lado donde el usuario esté. De eso se encargan
        // `sshCommand`/`rdpTarget` del store.
        //
        // La condición es tener pública y NO el modo del bridge: toda VM nace
        // en la NAT compartida, así que mirar el bridge daba "inalcanzable"
        // para una VM recién publicada.
        tienePublica: Boolean(vm.network.ip_address),
        host: vm.network.effective_ip,
        port: vm.obfuscated_ssh_port ?? null,
        notes: vm.provisioning_notes
      })
      // El diálogo de progreso vive en el AppShell, así que sobrevive a esto y
      // sigue mostrándose sobre la página de detalle.
      navigate(`/vms/${vm.id}`, { replace: true })
    },
    onError: (e) => {
      provisioning.fail()
      setError(errorMessage(e, t('vms.wizard.createFailed')))
    }
  })

  const selectedTemplate = templates.data?.find((t) => String(t.id) === form.template_id)
  const publicIpAvailable = netOptions.data?.public_ip.available ?? false
  // El motivo por el que no se puede, para elegir QUÉ decir. Los tres se
  // arreglan de formas distintas —pagar, esperar una IP, avisarle a un admin— y
  // el mensaje equivocado manda al usuario a hacer lo que no lo desbloquea.
  const publicIpReason = netOptions.data?.public_ip.reason ?? null
  // En un panel sobre red privada la pregunta «¿querés IP pública?» no existe:
  // se cambia el control entero, no se lo deshabilita. Ver la sección Red.
  const { esLaboratorio } = useOperationMode()

  // Al elegir plantilla, subir los recursos al mínimo que exige (Windows pide
  // 40 GB y 2 GB de RAM): evita que el alta falle recién al confirmar.
  useEffect(() => {
    if (!selectedTemplate) return
    setForm((f) => ({
      ...f,
      disk_gb: Math.max(f.disk_gb, selectedTemplate.min_disk_gb),
      memory_mb: Math.max(f.memory_mb, selectedTemplate.min_memory_mb)
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.template_id])

  const selectedPlan = plans.data?.find((p) => String(p.id) === form.plan_id)

  // La IP pública dedicada se cobra aparte del plan: es un recurso escaso e
  // independiente, y una VM en NAT compartida no la usa. Se replica acá la
  // misma fórmula del backend (`billing.rateFor`) para poder mostrar el costo
  // antes de confirmar; la cifra que vale es la que calcula el servidor.
  //
  // El precio sale del PLAN elegido (`effective_*` ya trae resuelta la herencia
  // del global) y no del global a secas, porque un plan puede fijar el suyo. Las
  // VMs a medida no tienen plan del cual heredar y usan siempre el global.
  const globalIpRate = netOptions.data?.public_ip.price_per_hour ?? settings.data?.price_per_public_ip_hour ?? 0
  const ipRate = !form.public_ip
    ? 0
    : (form.custom ? globalIpRate : (selectedPlan?.effective_public_ip_price_per_hour ?? globalIpRate))
  // El del rótulo del check, que se muestra antes de haber elegido plan.
  const ipRateLabel = selectedPlan?.effective_public_ip_price_per_hour ?? globalIpRate

  const computeRate = form.custom
    ? (settings.data
        ? settings.data.price_per_vcpu_hour * form.vcpus +
          settings.data.price_per_gb_ram_hour * (form.memory_mb / 1024) +
          settings.data.price_per_gb_disk_hour * form.disk_gb
        : 0)
    : (selectedPlan?.price_per_hour ?? 0)

  const hourlyRate = form.billing_exempt ? 0 : computeRate + ipRate

  // El mismo cálculo que `billing.assertCanAfford` hace en el servidor: hace
  // falta saldo para UN CICLO de cobro, no para una hora. `min_hours_to_create`
  // viene del resumen porque sale de la cadencia del ciclo, que vive en una
  // variable de entorno del backend; hardcodear el 1/60 acá dejaría al asistente
  // diciendo que no alcanza justo cuando el alta sí funciona.
  const afford = !summary.data || hourlyRate === 0 ||
    (summary.data.balance - summary.data.suspend_below) >= hourlyRate * summary.data.min_hours_to_create

  // Qué hay realmente adentro de «opciones avanzadas» para ESTE usuario y ESTE
  // formulario. Cuatro de los cinco campos son de administrador y el quinto solo
  // aplica a Linux: sin este cálculo, un usuario común con plantilla Windows
  // abría un panel vacío, que es el bug que se reportó.
  // El alta no tiene previsualización, así que el dato del DUEÑO sale de la
  // lista de usuarios, que ya viene cargada para quien puede elegir dueño y ya
  // trae `is_trial`. No duplica ninguna regla: quien decide sigue siendo
  // `createVm`, que pregunta por el dueño dentro de la transacción.
  const dueño = users.data?.data.find((u) => String(u.id) === form.owner_user_id)
  const dueñoEsTrial = Boolean(dueño?.is_trial)
  const puedeExceptuarTrialIp = hasPermission('network.public_ip.manage')
  const requiereExcepcionTrial = form.public_ip && dueñoEsTrial

  const canPickIp = canChooseIp && form.public_ip
  const showsSshKey = selectedTemplate?.os_family === 'linux'
  const hasAdvanced = canCustom || canPickIp || showsSshKey || canAssignOwner

  // Lo que el servidor puede dar todavía. Mientras la consulta no volvió se
  // asume que sí: bloquear el formulario por una query en vuelo mostraría «no
  // hay lugar» durante medio segundo en un host vacío, y quien lo lea no va a
  // esperar a ver si se corrige. Lo que no se puede es CREAR sin saberlo, y de
  // eso se encarga el backend, que comprueba lo mismo dentro de la transacción.
  const libre = capacity.data?.disponible ?? null
  const hayLugar = capacity.data ? capacity.data.can_create : true

  /** ¿Entra este tamaño en lo que queda? Espejo de `hostCapacity.evaluar`. */
  const entra = (vcpus: number, memoryMb: number, diskGb: number) =>
    !libre || (vcpus <= libre.vcpus && memoryMb <= libre.memory_mb && diskGb <= libre.disk_gb)

  const customEntra = !form.custom || entra(form.vcpus, form.memory_mb, form.disk_gb)

  const nameValid = /^[a-z0-9-]{3,64}$/.test(form.name)
  // La validación de los cuatro pasos viejos, ahora junta: el formulario es uno
  // solo, así que la condición para crear también.
  const canCreate = nameValid && (Boolean(form.template_id) || form.blank) && afford && hayLugar && customEntra &&
    (form.custom
      ? form.vcpus > 0 && form.memory_mb > 0 && form.disk_gb > 0
      : Boolean(form.plan_id)) &&
    // Si el dueño es de prueba, o se confirma la excepción o no se puede crear.
    // Sin esto el formulario se completa entero para comerse un 400 al final,
    // que es lo que pasaba hasta ahora.
    (!requiereExcepcionTrial || (puedeExceptuarTrialIp && excepcionTrial))

  return (
    <Box>
      <Typography variant="h5" sx={{ mb: 3 }}>{t('vms.wizard.title')}</Typography>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      <Grid container spacing={3}>
        <Grid size={{ xs: 12, lg: 8 }}>
          <Card>
            <CardContent sx={{ p: 3 }}>
              <Section title={t('vms.wizard.name')}>
                <TextField
                  fullWidth label={t('vms.wizard.name')} value={form.name}
                  error={Boolean(form.name) && !nameValid}
                  helperText={form.name && !nameValid
                    ? t('vms.wizard.nameInvalid')
                    : t('vms.wizard.nameHint')}
                  onChange={(e) => setForm({ ...form, name: e.target.value.toLowerCase() })}
                />
              </Section>

              <Section title={t('vms.wizard.os')}>
                {templates.data?.length === 0 && (
                  <Alert severity="warning">
                    {t('vms.wizard.noTemplates')}
                  </Alert>
                )}
                <Grid container spacing={1.5}>
                  {(templates.data || []).filter((p) => p.enabled).map((plantilla: OsTemplate) => {
                    const selected = String(plantilla.id) === form.template_id && !form.blank
                    return (
                      <Grid size={{ xs: 12, sm: 6 }} key={plantilla.id}>
                        <Card sx={{ borderColor: selected ? 'primary.main' : undefined, borderWidth: selected ? 2 : 1 }}>
                          <CardActionArea onClick={() => setForm({ ...form, template_id: String(plantilla.id), blank: false })}>
                            <CardContent sx={{ py: 1.5 }}>
                              <Stack direction="row" spacing={1.5} alignItems="center">
                                <Typography sx={{ fontSize: 26 }}>{OS_ICON[plantilla.os_variant || ''] || '💿'}</Typography>
                                <Box sx={{ minWidth: 0 }}>
                                  <Typography variant="body2" fontWeight={500} noWrap>{plantilla.name}</Typography>
                                  <Typography variant="caption" color="text.secondary">
                                    {t('vms.wizard.templateSpecs', { disk: plantilla.min_disk_gb, ram: gb(plantilla.min_memory_mb) })}
                                  </Typography>
                                </Box>
                              </Stack>
                            </CardContent>
                          </CardActionArea>
                        </Card>
                      </Grid>
                    )
                  })}

                  {/* Máquina vacía: una opción más al lado de las plantillas y no
                      un interruptor aparte, porque es la misma decisión -- «qué
                      sistema le pongo» -- y una de sus respuestas es «ninguno,
                      lo instalo yo». */}
                  {canBlank && (
                    <Grid size={{ xs: 12, sm: 6 }}>
                      <Card sx={{ borderColor: form.blank ? 'primary.main' : undefined, borderWidth: form.blank ? 2 : 1 }}>
                        <CardActionArea onClick={() => setForm({ ...form, blank: true, template_id: '' })}>
                          <CardContent sx={{ py: 1.5 }}>
                            <Stack direction="row" spacing={1.5} alignItems="center">
                              <Typography sx={{ fontSize: 26 }}>📀</Typography>
                              <Box sx={{ minWidth: 0 }}>
                                <Typography variant="body2" fontWeight={500} noWrap>{t('vms.wizard.blankVm')}</Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {t('vms.wizard.blankVmSpecs')}
                                </Typography>
                              </Box>
                            </Stack>
                          </CardContent>
                        </CardActionArea>
                      </Card>
                    </Grid>
                  )}
                </Grid>

                {form.blank && (
                  <Alert severity="info" sx={{ mt: 1.5 }}>{t('vms.wizard.blankVmHint')}</Alert>
                )}
              </Section>

              <Section title={t('vms.wizard.plan')}>
                {plans.data?.length === 0 && (
                  <Alert severity="warning">
                    {t('vms.wizard.noPlans')}
                  </Alert>
                )}
                {/* El servidor lleno se avisa una sola vez y arriba de todo: si
                    no entra ningún plan, deshabilitar las seis tarjetas con el
                    mismo cartelito repetido no informa más y se lee peor. */}
                {!hayLugar && (
                  <Alert severity="error" sx={{ mb: 2 }}>{t('vms.wizard.hostFull')}</Alert>
                )}
                {/* Que la máquina se borra si la cuenta se queda sin saldo se
                    avisa ACÁ, antes de elegir nada, y no cuando ya pasó. Es la
                    misma promesa que hacen las tarjetas grisadas: el formulario
                    dice las condiciones antes de confirmar. */}
                {summary.data?.is_trial && (
                  <Alert severity="info" sx={{ mb: 2 }}>{t('vms.wizard.trialDeletes')}</Alert>
                )}
                <Grid container spacing={1.5}>
                  {(plans.data || []).map((p) => {
                    const selected = String(p.id) === form.plan_id
                    // Un plan que no llega a los mínimos de la plantilla elegida
                    // se muestra deshabilitado y con el motivo: es mejor que
                    // dejarlo elegir y fallar al confirmar.
                    const tooSmall = Boolean(selectedTemplate) &&
                      (p.disk_gb < selectedTemplate!.min_disk_gb || p.memory_mb < selectedTemplate!.min_memory_mb)
                    // Y el mismo trato para el que no entra en lo que le queda
                    // al host. Es la misma promesa que el de arriba: el
                    // formulario dice que no ANTES de confirmar, no después.
                    const noEntra = !entra(p.vcpus, p.memory_mb, p.disk_gb)
                    // Tercer motivo, y el único que no depende del servidor sino
                    // de quién está mirando: el plan que no admite cuentas de
                    // prueba. Viene resuelto del backend en `selectable` —la
                    // pantalla no sabe si el usuario es trial, y no debería
                    // tener que deducirlo.
                    const noParaTrial = !p.selectable
                    const bloqueado = tooSmall || noEntra || noParaTrial
                    return (
                      <Grid size={{ xs: 12, sm: 6 }} key={p.id}>
                        <Card sx={{
                          borderColor: selected ? 'primary.main' : undefined,
                          borderWidth: selected ? 2 : 1,
                          opacity: bloqueado ? 0.5 : 1
                        }}>
                          <CardActionArea
                            disabled={bloqueado}
                            onClick={() => setForm({ ...form, plan_id: String(p.id), custom: false })}
                          >
                            <CardContent>
                              <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                                <Box sx={{ minWidth: 0 }}>
                                  <Typography variant="body2" fontWeight={500}>{p.name}</Typography>
                                  <Typography variant="caption" color="text.secondary" display="block">
                                    {p.vcpus} vCPU · {gb(p.memory_mb)} GB RAM · {p.disk_gb} GB
                                  </Typography>
                                  {tooSmall && (
                                    <Typography variant="caption" color="error">
                                      {t('vms.wizard.tooSmall', { template: selectedTemplate!.name })}
                                    </Typography>
                                  )}
                                  {!tooSmall && noEntra && (
                                    <Typography variant="caption" color="error">
                                      {t('vms.wizard.noCapacity')}
                                    </Typography>
                                  )}
                                  {/* Último en la cadena de motivos, y a
                                      propósito: los otros dos son impedimentos
                                      reales —no entra, no alcanza— y este es una
                                      condición de la cuenta que se resuelve
                                      pagando. Si coinciden, conviene leer primero
                                      el que no tiene salida. */}
                                  {!tooSmall && !noEntra && noParaTrial && (
                                    <Typography variant="caption" color="warning.main">
                                      {t('vms.wizard.trialPlan')}
                                    </Typography>
                                  )}
                                </Box>
                                <Box sx={{ textAlign: 'right', flexShrink: 0, pl: 1 }}>
                                  <Typography variant="body2" fontWeight={500}>
                                    {precio(p.price_per_hour)}
                                  </Typography>
                                  <Typography variant="caption" color="text.secondary" display="block">{etiqueta}</Typography>
                                  {/* La unidad de venta va grande; las otras
                                      cadencias, debajo. En ese orden. */}
                                  <Equivalencia hourly={p.price_per_hour} />
                                </Box>
                              </Stack>
                            </CardContent>
                          </CardActionArea>
                        </Card>
                      </Grid>
                    )
                  })}
                </Grid>

                {form.billing_exempt ? (
                  <Alert severity="success" sx={{ mt: 2 }}>
                    <Trans k="vms.wizard.exemptNotice" c={{ b: <b /> }} v={{ free: t('vms.list.noCharge') }} />
                  </Alert>
                ) : summary.data && (
                  <Alert severity={afford ? 'info' : 'warning'} sx={{ mt: 2 }}>
                    {t('vms.wizard.balance')} <b>{conMoneda(summary.data.balance, summary.data.currency, summary.data.currency_position)}</b>
                    {hourlyRate > 0 && (
                      <Trans k="vms.wizard.costs" c={{ b: <b /> }}
                        v={{ price: precio(hourlyRate), unit: etiqueta, equivalence: equivalencia(hourlyRate) }} />
                    )}
                    {ipRate > 0 && computeRate > 0 && (
                      <>{t('vms.wizard.costBreakdown', { plan: precio(computeRate), ip: precio(ipRate) })}</>
                    )}
                    {!afford && <>{t('vms.wizard.notEnoughBalance')}</>}
                  </Alert>
                )}

                {/* Justo después del saldo, que es donde aparece la pregunta:
                    el usuario acaba de leer «tenés X y esto cuesta Y por mes». */}
                <CtaPresupuesto contexto="vm" sx={{ mt: 2 }} />
              </Section>

              <Section title={t('vms.wizard.network')}>
                {/* En un panel sobre red privada la pregunta directamente no
                    existe: no hay ninguna dirección pública que pedir. Se
                    reemplaza el checkbox por la explicación de cómo se llega a
                    la máquina en este panel, en vez de dejar un control
                    deshabilitado que hay que leer y descartar en cada alta.

                    Es una rama y no un `disabled` porque las dos cosas dicen
                    distinto: deshabilitado significa «hoy no podés», y acá el
                    mensaje correcto es «acá se entra de otra forma». */}
                {esLaboratorio
                  ? <Alert severity="info">{t('vms.wizard.homelabNetwork')}</Alert>
                  : <>
                {/* Un checkbox y no el RadioGroup sobre bridges que estaba antes.
                    Aquel se le renderizaba VACÍO al usuario común: se alimentaba
                    de `GET /network/bridges`, que exige `network.bridges.read`
                    —un permiso de infraestructura que el rol Usuario no tiene—,
                    así que la query devolvía 403 y la lista quedaba `undefined`.
                    Y la pregunta correcta tampoco era «qué bridge querés»: el
                    usuario no sabe ni tiene por qué saber que existe un `vmlan`.
                    Lo que decide es si quiere una IP pública; el bridge lo elige
                    el backend a partir de ese booleano. */}
                <FormControlLabel
                  sx={{ alignItems: 'flex-start', ml: 0 }}
                  control={
                    <Checkbox
                      checked={form.public_ip}
                      disabled={!publicIpAvailable}
                      onChange={(e) => setForm({ ...form, public_ip: e.target.checked, ip_pool_id: '' })}
                    />
                  }
                  label={
                    <Box sx={{ pt: 1 }}>
                      <Typography variant="body2">
                        {t('vms.wizard.dedicatedIp')}
                        {ipRateLabel > 0 && <Trans k="vms.wizard.dedicatedIpPrice" c={{ b: <b /> }} v={{ price: precio(ipRateLabel), unit: etiqueta }} />}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {t('vms.wizard.dedicatedIpHelp')}
                      </Typography>
                    </Box>
                  }
                />

                {!publicIpAvailable && (
                  // `info` y no `warning` para el trial: no es que algo salió
                  // mal, es una función que todavía no está habilitada y que se
                  // habilita sola pagando. Pintarlo de amarillo lo haría leer
                  // como una falla del panel.
                  //
                  // `disabled` va en el mismo grupo por la misma razón: es una
                  // decisión deliberada del operador, no algo roto. Se quedan en
                  // amarillo los dos que sí son una carencia -- no queda ninguna
                  // dirección libre, o falta configurar el bridge.
                  <Alert
                    severity={publicIpReason === 'trial' || publicIpReason === 'disabled' ? 'info' : 'warning'}
                    sx={{ mt: 1 }}
                  >
                    {publicIpReason === 'trial' && (
                      <>
                        {t('vms.wizard.trialNoIp')}
                        <Typography variant="caption" component="p" sx={{ mt: 1 }}>
                          {t('vms.wizard.trialNoIpStillWorks')}
                        </Typography>
                      </>
                    )}
                    {publicIpReason === 'no_bridge' && t('vms.wizard.noBridge')}
                    {publicIpReason === 'disabled' && t('vms.wizard.dedicatedIpDisabled')}
                    {/* Un caso por motivo, y NO un `else` que se lleve todo lo que
                        sobre: cuando esto era una lista negra, cada motivo nuevo
                        caía en «no hay IPs libres» -- el mensaje que manda a
                        esperar a que se libere una, que es justo lo que no
                        destraba ni a `trial` ni a `disabled`. */}
                    {publicIpReason === 'no_ips' && t('vms.wizard.noFreeIps')}
                  </Alert>
                )}

                {/* El dueño elegido es una cuenta de prueba. El cartel de arriba
                    no lo cubre: se calcula para quien mira, y un administrador
                    nunca es trial. Nombra el email porque el selector de dueño
                    vive abajo, adentro de «opciones avanzadas», y se puede estar
                    mirando esta sección sin recordar a quién se le crea la VM. */}
                {requiereExcepcionTrial && !puedeExceptuarTrialIp && (
                  <Alert severity="info" sx={{ mt: 1 }}>{t('vms.trialException.noPermission')}</Alert>
                )}
                {requiereExcepcionTrial && puedeExceptuarTrialIp && (
                  <Alert severity="warning" sx={{ mt: 1 }}>
                    <Trans k="vms.trialException.owner" c={{ b: <b /> }} v={{ email: dueño?.email ?? '' }} />
                    <FormControlLabel
                      sx={{ alignItems: 'flex-start', ml: 0, mt: 1 }}
                      control={<Checkbox checked={excepcionTrial} onChange={(e) => setExcepcionTrial(e.target.checked)} />}
                      label={
                        <Box sx={{ pt: 1 }}>
                          <Typography variant="body2">{t('vms.trialException.consent')}</Typography>
                          <Typography variant="caption" color="text.secondary" display="block">
                            {t('vms.trialException.stillTrial')}
                          </Typography>
                          <Typography variant="caption" color="text.secondary" display="block">
                            {t('vms.trialException.sweepRisk')}
                          </Typography>
                          <Typography variant="caption" color="text.secondary" display="block">
                            {t('vms.trialException.audited')}
                          </Typography>
                        </Box>
                      }
                    />
                  </Alert>
                )}

                {form.public_ip
                  ? !canChooseIp && (
                    <Alert severity="info" sx={{ mt: 1 }}>
                      {t('vms.wizard.autoAssigned')}
                    </Alert>
                    )
                  : (
                    <Alert severity="info" sx={{ mt: 1 }}>
                      <Trans k="vms.wizard.privateIpHelp" c={{ b: <b /> }}
                        v={{ privateIp: t('vms.wizard.privateIp'), notReachable: t('vms.wizard.notReachable') }} />
                    </Alert>
                    )}
                    </>}

                <Alert severity="info" sx={{ mt: 2 }}>
                  <Trans k="vms.wizard.staticNetHelp" c={{ b: <b /> }}
                    v={{ provisioner: selectedTemplate?.os_family === 'windows' ? 'cloudbase-init' : 'cloud-init' }} />
                </Alert>
              </Section>

              {/* El botón solo aparece si hay algo adentro. El bug reportado no
                  fue únicamente la sección Red vacía: el `Collapse` tiene cinco
                  hijos y cuatro están detrás de permisos de administrador, así
                  que a un usuario común con plantilla Windows el botón le abría
                  un panel en blanco. Ofrecer abrir algo que no tiene contenido
                  es peor que no ofrecerlo. */}
              {hasAdvanced && (
              <>
              <Divider sx={{ mb: 2 }} />

              <Button
                onClick={() => setAdvanced((a) => !a)}
                startIcon={advanced ? <ExpandLessIcon /> : <ExpandMoreIcon />}
                sx={{ mb: 1 }}
              >
                {advanced ? t('vms.wizard.hideAdvanced') : t('vms.wizard.showAdvanced')}
              </Button>

              <Collapse in={advanced} unmountOnExit>
                <Stack spacing={3} sx={{ pt: 2 }}>
                  {canCustom && (
                    <Box>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={form.billing_exempt}
                            onChange={(e) => setForm({ ...form, billing_exempt: e.target.checked })}
                          />
                        }
                        label={t('vms.wizard.exempt')}
                      />
                      <Typography variant="caption" color="text.secondary" display="block">
                        {t('vms.wizard.exemptHelp')}
                      </Typography>
                    </Box>
                  )}

                  {canCustom && (
                    <Box>
                      <FormControlLabel
                        control={
                          <Switch
                            checked={form.custom}
                            onChange={(e) => setForm({ ...form, custom: e.target.checked, plan_id: '' })}
                          />
                        }
                        label={t('vms.wizard.custom')}
                      />
                      <Collapse in={form.custom}>
                        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ my: 2 }}>
                          {PRESETS.map((p) => {
                            const ok = !selectedTemplate ||
                              (p.disk_gb >= selectedTemplate.min_disk_gb && p.memory_mb >= selectedTemplate.min_memory_mb)
                            const active = form.vcpus === p.vcpus && form.memory_mb === p.memory_mb && form.disk_gb === p.disk_gb
                            return (
                              <Chip
                                key={p.key} label={`${t(p.key)} · ${p.vcpus} vCPU / ${p.memory_mb / 1024} GB / ${p.disk_gb} GB`}
                                color={active ? 'primary' : 'default'} variant={active ? 'filled' : 'outlined'}
                                disabled={!ok}
                                onClick={() => setForm({ ...form, vcpus: p.vcpus, memory_mb: p.memory_mb, disk_gb: p.disk_gb })}
                              />
                            )
                          })}
                        </Stack>
                        {/* El tope del host se marca en el campo que se pasó y
                            no en un cartel general: acá el usuario escribe tres
                            números y necesita saber CUÁL sobra. El mínimo de la
                            plantilla cede el `helperText` cuando hay exceso,
                            porque el que bloquea es el techo. */}
                        <Grid container spacing={2}>
                          <Grid size={{ xs: 12, sm: 4 }}>
                            <TextField fullWidth type="number" label={t('vms.detail.vcpus')} value={form.vcpus}
                              error={libre !== null && form.vcpus > libre.vcpus}
                              helperText={libre && form.vcpus > libre.vcpus ? t('vms.wizard.max', { value: libre.vcpus }) : ' '}
                              onChange={(e) => setForm({ ...form, vcpus: Number(e.target.value) })} />
                          </Grid>
                          <Grid size={{ xs: 12, sm: 4 }}>
                            <TextField fullWidth type="number" label={t('vms.wizard.memoryMb')} value={form.memory_mb}
                              error={libre !== null && form.memory_mb > libre.memory_mb}
                              helperText={libre && form.memory_mb > libre.memory_mb
                                ? t('vms.wizard.max', { value: libre.memory_mb })
                                : (selectedTemplate ? t('vms.wizard.min', { value: selectedTemplate.min_memory_mb }) : ' ')}
                              onChange={(e) => setForm({ ...form, memory_mb: Number(e.target.value) })} />
                          </Grid>
                          <Grid size={{ xs: 12, sm: 4 }}>
                            <TextField fullWidth type="number" label={t('vms.wizard.diskGb')} value={form.disk_gb}
                              error={libre !== null && form.disk_gb > libre.disk_gb}
                              helperText={libre && form.disk_gb > libre.disk_gb
                                ? t('vms.wizard.max', { value: libre.disk_gb })
                                : (selectedTemplate ? t('vms.wizard.min', { value: selectedTemplate.min_disk_gb }) : ' ')}
                              onChange={(e) => setForm({ ...form, disk_gb: Number(e.target.value) })} />
                          </Grid>
                        </Grid>
                        <Alert severity="info" sx={{ mt: 2 }}>
                          <Trans k="vms.wizard.unitPricing" c={{ b: <b /> }}
                            v={{ price: precio(hourlyRate), unit: etiqueta, hour: credito(hourlyRate) }} />
                        </Alert>
                      </Collapse>
                    </Box>
                  )}

                  {canPickIp && (
                    <TextField select fullWidth label={t('vms.wizard.ipAddress')} value={form.ip_pool_id}
                      helperText={t('vms.wizard.autoIpHint')}
                      onChange={(e) => setForm({ ...form, ip_pool_id: e.target.value })}>
                      <MenuItem value="">{t('vms.wizard.autoAssign')}</MenuItem>
                      {(freeIps.data?.data || []).map((ip) => (
                        <MenuItem key={ip.id} value={String(ip.id)}>{ip.ip_address}</MenuItem>
                      ))}
                    </TextField>
                  )}

                  {selectedTemplate?.os_family === 'linux' && (
                    <TextField fullWidth multiline minRows={2} label={t('vms.wizard.sshKey')}
                      helperText={t('vms.wizard.sshKeyHint')}
                      value={form.ssh_public_key} onChange={(e) => setForm({ ...form, ssh_public_key: e.target.value })} />
                  )}

                  {canAssignOwner && (
                    <TextField select fullWidth label={t('vms.detail.owner')} value={form.owner_user_id}
                      helperText={t('vms.wizard.ownerHint')}
                      onChange={(e) => setForm({ ...form, owner_user_id: e.target.value })}>
                      <MenuItem value="">{t('vms.wizard.myself')}</MenuItem>
                      {(users.data?.data || []).map((u) => (
                        <MenuItem key={u.id} value={String(u.id)}>{u.email}</MenuItem>
                      ))}
                    </TextField>
                  )}
                </Stack>
              </Collapse>
              </>
              )}
            </CardContent>
          </Card>

          <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
            <Button variant="contained" disabled={!canCreate || createMutation.isPending}
              onClick={() => { setError(null); createMutation.mutate() }}>
              {t('common.actions.create')}
            </Button>
            <Button disabled={createMutation.isPending} onClick={() => navigate('/vms')}>{t('common.actions.cancel')}</Button>
          </Stack>
        </Grid>

        {/* Resumen: lo que antes era el paso "Confirmar". Como panel lateral se
            ve mientras se completa el formulario, en vez de recién al final. */}
        <Grid size={{ xs: 12, lg: 4 }}>
          <Card sx={{ position: { lg: 'sticky' }, top: { lg: 88 } }}>
            <CardContent>
              <Typography variant="subtitle1" fontWeight={500} sx={{ mb: 2 }}>{t('common.summary')}</Typography>
              <Stack spacing={1.5}>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('vms.wizard.name')}</Typography>
                  <Typography variant="body2">{form.name || '—'}</Typography>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('vms.wizard.os')}</Typography>
                  <Typography variant="body2">{selectedTemplate?.name || '—'}</Typography>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('vms.wizard.plan')}</Typography>
                  <Typography variant="body2">
                    {form.custom ? 'A medida' : (selectedPlan?.name || '—')}
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('common.resources')}</Typography>
                  <Typography variant="body2">
                    {form.custom
                      ? `${form.vcpus} vCPU · ${form.memory_mb} MB RAM · ${form.disk_gb} GB disco`
                      : (selectedPlan
                          ? `${selectedPlan.vcpus} vCPU · ${selectedPlan.memory_mb} MB RAM · ${selectedPlan.disk_gb} GB disco`
                          : '—')}
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('common.cost')}</Typography>
                  {form.billing_exempt ? (
                    <Typography variant="body2" color="success.main" fontWeight={500}>{t('common.noCharge')}</Typography>
                  ) : (
                    <>
                      <Typography variant="body2">
                        {hourlyRate > 0
                          ? t('vms.wizard.priceWithCurrency', {
                            price: precioConMoneda(hourlyRate), unit: etiqueta
                          })
                          : '—'}
                      </Typography>
                      {hourlyRate > 0 && <Equivalencia hourly={hourlyRate} />}
                      {/* El desglose importa: la IP pública cuesta casi como un
                          plan chico, y sin verlo separado parece que el plan
                          subió de precio. */}
                      {ipRate > 0 && computeRate > 0 && (
                        <Typography variant="caption" color="text.secondary" display="block">
                          {t('vms.wizard.costSplit', {
                            compute: precio(computeRate),
                            what: form.custom ? t('vms.wizard.compute') : t('vms.wizard.planWord'),
                            ip: precio(ipRate)
                          })}
                        </Typography>
                      )}
                    </>
                  )}
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('vms.wizard.network')}</Typography>
                  <Typography variant="body2">
                    {form.public_ip ? t('vms.wizard.dedicatedIp') : t('vms.wizard.sharedNat')}
                    {form.public_ip && form.ip_pool_id && ` — ${freeIps.data?.data.find((i) => String(i.id) === form.ip_pool_id)?.ip_address}`}
                    {form.public_ip && !form.ip_pool_id && t('vms.wizard.autoIp')}
                  </Typography>
                </Box>
                {form.owner_user_id && (
                  <Box>
                    <Typography variant="caption" color="text.secondary">{t('vms.detail.owner')}</Typography>
                    <Typography variant="body2">
                      {users.data?.data.find((u) => String(u.id) === form.owner_user_id)?.email}
                    </Typography>
                  </Box>
                )}
              </Stack>
            </CardContent>
          </Card>
        </Grid>
      </Grid>
    </Box>
  )
}
