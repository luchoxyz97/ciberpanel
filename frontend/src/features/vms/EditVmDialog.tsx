import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Stack, TextField,
  Typography, Alert, Card, CardActionArea, CardContent, Box, Chip, Checkbox,
  FormControlLabel, Divider, Grid2 as Grid, CircularProgress, Table, TableBody,
  TableCell, TableRow
} from '@mui/material'
import { vmsApi, plansApi, networkApi, hostApi, type Vm, type EditPreview } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { useDebounced } from '../../shared/useDebounced'
import { CATALOGO_STALE_MS } from '../../app/queryClient'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { gb } from '../../shared/format'
import { useUnidadDePrecio } from '../../shared/useUnidadDePrecio'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

/**
 * Edición de una VM ya creada: plan, red, recursos y nombre.
 *
 * Reemplaza al viejo diálogo «Recursos», que solo movía vCPU/RAM/disco. Dos
 * decisiones de diseño que explican cómo está armado:
 *
 * - **Todo se previsualiza en el servidor antes de aplicar.** Las consecuencias
 *   de editar no se leen del formulario: la tarifa cambia, los puertos
 *   publicados pasan a ser internos (o al revés) y la VM puede salirse del
 *   catálogo. Calcular eso acá obligaría a duplicar las reglas de facturación y
 *   de red del backend, que es exactamente donde una copia se desincroniza.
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
  const { precio, precioConMoneda, etiqueta, equivalencia } = useUnidadDePrecio()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canCustom = hasPermission('plans.manage')

  const [error, setError] = useState<string | null>(null)
  // El consentimiento explícito para exceptuar la regla de cuentas de prueba.
  // Vive acá y no en `form` porque no es parte del cambio pedido: es la
  // confirmación de quien lo aplica, y no se previsualiza.
  const [excepcionTrial, setExcepcionTrial] = useState(false)
  const [modo, setModo] = useState<'plan' | 'medida'>(vm.plan ? 'plan' : 'medida')
  const [form, setForm] = useState({
    plan_id: vm.plan ? String(vm.plan.id) : '',
    vcpus: String(vm.vcpus),
    memory_mb: String(vm.memory_mb),
    disk_gb: String(vm.disk_gb),
    public_ip: Boolean(vm.network.ip_address),
    name: vm.name
  })

  // Al reabrir, el formulario vuelve a partir del estado real de la VM: si no,
  // conservaría lo que se tipeó en una edición que se canceló.
  useEffect(() => {
    if (!open) return
    setError(null)
    // Un consentimiento que sobrevive a un «Cancelar» es un consentimiento que
    // nadie dio en esta sesión.
    setExcepcionTrial(false)
    setModo(vm.plan ? 'plan' : 'medida')
    setForm({
      plan_id: vm.plan ? String(vm.plan.id) : '',
      vcpus: String(vm.vcpus),
      memory_mb: String(vm.memory_mb),
      disk_gb: String(vm.disk_gb),
      public_ip: Boolean(vm.network.ip_address),
      name: vm.name
    })
  }, [open, vm])

  const plans = useQuery({ queryKey: qk.plans, queryFn: plansApi.list, enabled: open, staleTime: CATALOGO_STALE_MS })
  const netOptions = useQuery({ queryKey: qk.networkOptions, queryFn: networkApi.options, enabled: open, staleTime: CATALOGO_STALE_MS })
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
  const entraDelta = (vcpus: number, memoryMb: number, diskGb: number) =>
    !libre || (
      vcpus - vm.vcpus <= libre.vcpus &&
      memoryMb - vm.memory_mb <= libre.memory_mb &&
      diskGb - vm.disk_gb <= libre.disk_gb
    )

  /** Lo que se le manda al servidor: solo lo que de verdad cambia. */
  function patch (): Record<string, unknown> {
    const p: Record<string, unknown> = {}
    if (modo === 'plan' && form.plan_id && form.plan_id !== String(vm.plan?.id ?? '')) {
      p.plan_id = Number(form.plan_id)
    }
    if (modo === 'medida') {
      if (Number(form.vcpus) !== vm.vcpus) p.vcpus = Number(form.vcpus)
      if (Number(form.memory_mb) !== vm.memory_mb) p.memory_mb = Number(form.memory_mb)
      if (Number(form.disk_gb) !== vm.disk_gb) p.disk_gb = Number(form.disk_gb)
    }
    // Tener pública, no el modo del bridge: con el binario viejo el check
    // aparecía DESMARCADO en una VM que sí la tenía.
    if (form.public_ip !== Boolean(vm.network.ip_address)) p.public_ip = form.public_ip
    if (form.name !== vm.name) p.name = form.name
    return p
  }

  const cambios = patch()
  const hayCambios = Object.keys(cambios).length > 0

  // La previsualización se pide con cada cambio del formulario. Es barata
  // (ninguna escritura) y es lo que hace que el usuario vea el precio nuevo y el
  // destino de sus puertos ANTES de confirmar, no después.
  //
  // Pero con retardo: sin él, el nombre —que se escribe letra por letra— metía
  // una `queryKey` nueva por tecla, y con ella un POST por tecla. 300 ms es lo
  // que tarda una pausa entre palabras: quien termina de escribir ve el precio
  // igual de rápido, y quien está en la mitad no dispara nada.
  const cambiosJson = useDebounced(JSON.stringify(cambios), 300)

  const preview = useQuery<EditPreview>({
    queryKey: [...qk.vm(vm.id), 'edit-preview', cambiosJson],
    queryFn: () => vmsApi.editPreview(vm.id, JSON.parse(cambiosJson)),
    enabled: open && cambiosJson !== '{}',
    staleTime: 30_000
  })

  // Se lee antes de `p` a propósito: `mutationFn` corre cuando el usuario
  // aprieta, no en el render, así que toma el valor vigente en ese momento.
  const mandaExcepcion = Boolean(excepcionTrial && preview.data?.excepcion_trial_ip?.necesaria)

  const guardar = useMutation({
    // El consentimiento se manda acá y no en `patch()`: si entrara en los
    // cambios, tildar la casilla dispararía una previsualización nueva de algo
    // que no cambió.
    mutationFn: () => vmsApi.resize(vm.id, mandaExcepcion ? { ...cambios, override_trial_ip: true } : cambios),
    onSuccess: () => onDone(t('vms.edit.toastUpdated')),
    onError: (e) => setError(errorMessage(e, t('vms.edit.applyFailed')))
  })

  const p = preview.data
  // Que el servidor diga que la excepción hace falta Y que quien mira pueda
  // hacerla. Con una sola de las dos no hay nada que confirmar.
  const requiereConsentimiento = Boolean(p?.excepcion_trial_ip?.necesaria && p.excepcion_trial_ip.disponible)
  const puedeGuardar = hayCambios && Boolean(p?.aplicable) && (!requiereConsentimiento || excepcionTrial) && !guardar.isPending

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="md">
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
            <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('plans.name')}</Typography>
            <TextField fullWidth size="small" value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              helperText={t('vms.edit.nameHint')} />
          </Box>

          <Box>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
              <Typography variant="subtitle2">{t('common.size')}</Typography>
              {canCustom && (
                <>
                  <Chip size="small" label={t('vms.edit.catalogPlan')} variant={modo === 'plan' ? 'filled' : 'outlined'}
                    color={modo === 'plan' ? 'primary' : 'default'} onClick={() => setModo('plan')} />
                  <Chip size="small" label={t('vms.edit.custom')} variant={modo === 'medida' ? 'filled' : 'outlined'}
                    color={modo === 'medida' ? 'primary' : 'default'} onClick={() => setModo('medida')} />
                </>
              )}
            </Stack>

            {modo === 'plan' ? (
              <Grid container spacing={1}>
                {(plans.data || []).map((plan) => {
                  // Un plan con menos disco no se ofrece: el qcow2 no se puede
                  // achicar sin arriesgar los datos del huésped, y dejar
                  // elegirlo para fallar al confirmar sería peor que no
                  // mostrarlo.
                  const chico = plan.disk_gb < vm.disk_gb
                  // Y el que no entra en lo que le queda al servidor, tampoco:
                  // el backend lo rechaza igual, y con el diálogo ya cerrado.
                  const noEntra = !entraDelta(plan.vcpus, plan.memory_mb, plan.disk_gb)
                  // El mismo tercer motivo que en el asistente. Acá `selectable`
                  // habla de QUIEN MIRA y el backend decide por el DUEÑO de la
                  // VM: para el caso normal —un usuario editando su propia
                  // máquina— son la misma persona, y para un administrador
                  // mirando una ajena la vista previa igual trae el problema
                  // resuelto contra el dueño.
                  const noParaTrial = !plan.selectable
                  const bloqueado = chico || noEntra || noParaTrial
                  const elegido = form.plan_id === String(plan.id)
                  return (
                    <Grid size={{ xs: 12, sm: 6 }} key={plan.id}>
                      <Card variant="outlined" sx={{
                        borderColor: elegido ? 'primary.main' : 'divider',
                        borderWidth: elegido ? 2 : 1,
                        opacity: bloqueado ? 0.5 : 1
                      }}>
                        <CardActionArea disabled={bloqueado} onClick={() => setForm({ ...form, plan_id: String(plan.id) })}>
                          <CardContent sx={{ py: 1.5 }}>
                            <Stack direction="row" justifyContent="space-between" alignItems="flex-start">
                              <Box sx={{ minWidth: 0 }}>
                                <Typography variant="body2" fontWeight={500}>{plan.name}</Typography>
                                <Typography variant="caption" color="text.secondary" display="block">
                                  {plan.vcpus} vCPU · {gb(plan.memory_mb)} GB RAM · {plan.disk_gb} GB
                                </Typography>
                                {chico && (
                                  <Typography variant="caption" color="error">
                                    {t('vms.edit.planTooSmall', { disk: vm.disk_gb })}
                                  </Typography>
                                )}
                                {!chico && noEntra && (
                                  <Typography variant="caption" color="error">
                                    {t('vms.wizard.noCapacity')}
                                  </Typography>
                                )}
                                {!chico && !noEntra && noParaTrial && (
                                  <Typography variant="caption" color="warning.main">
                                    {t('vms.wizard.trialPlan')}
                                  </Typography>
                                )}
                              </Box>
                              <Typography variant="body2" fontWeight={500} sx={{ flexShrink: 0, pl: 1 }}>
                                {precio(plan.price_per_hour)}
                              </Typography>
                            </Stack>
                          </CardContent>
                        </CardActionArea>
                      </Card>
                    </Grid>
                  )
                })}
              </Grid>
            ) : (
              <Grid container spacing={2}>
                <Grid size={4}>
                  <TextField fullWidth size="small" type="number" label={t('vms.detail.vcpus')} value={form.vcpus}
                    error={libre !== null && Number(form.vcpus) - vm.vcpus > libre.vcpus}
                    helperText={libre && Number(form.vcpus) - vm.vcpus > libre.vcpus
                      ? t('vms.wizard.max', { value: vm.vcpus + libre.vcpus })
                      : ' '}
                    onChange={(e) => setForm({ ...form, vcpus: e.target.value })} />
                </Grid>
                <Grid size={4}>
                  <TextField fullWidth size="small" type="number" label={t('vms.wizard.memoryMb')} value={form.memory_mb}
                    error={libre !== null && Number(form.memory_mb) - vm.memory_mb > libre.memory_mb}
                    helperText={libre && Number(form.memory_mb) - vm.memory_mb > libre.memory_mb
                      ? t('vms.wizard.max', { value: vm.memory_mb + libre.memory_mb })
                      : ' '}
                    onChange={(e) => setForm({ ...form, memory_mb: e.target.value })} />
                </Grid>
                <Grid size={4}>
                  <TextField fullWidth size="small" type="number" label={t('vms.wizard.diskGb')} value={form.disk_gb}
                    error={libre !== null && Number(form.disk_gb) - vm.disk_gb > libre.disk_gb}
                    helperText={libre && Number(form.disk_gb) - vm.disk_gb > libre.disk_gb
                      ? t('vms.wizard.max', { value: vm.disk_gb + libre.disk_gb })
                      : t('vms.edit.onlyGrows')}
                    onChange={(e) => setForm({ ...form, disk_gb: e.target.value })} />
                </Grid>
              </Grid>
            )}
          </Box>

          <Box>
            <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('vms.wizard.network')}</Typography>
            <FormControlLabel
              sx={{ alignItems: 'flex-start', ml: 0 }}
              control={
                <Checkbox
                  checked={form.public_ip}
                  // Sacarla siempre se puede; ponerla depende de que quede
                  // alguna libre en el pool Y de que la cuenta no sea de prueba.
                  // Las dos condiciones vienen resueltas en `available`; el
                  // motivo se usa abajo para decir cuál de las dos falta.
                  disabled={!form.public_ip && !netOptions.data?.public_ip.available}
                  onChange={(e) => setForm({ ...form, public_ip: e.target.checked })}
                />
              }
              label={
                <Box sx={{ pt: 1 }}>
                  <Typography variant="body2">
                    {t('vms.wizard.dedicatedIp')}
                    {netOptions.data && <Trans k="vms.edit.publicIpPrice" c={{ b: <b /> }}
                      v={{ price: precioConMoneda(netOptions.data.public_ip.price_per_hour), unit: etiqueta }} />}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {t('vms.edit.uncheckHelp')}
                  </Typography>
                </Box>
              }
            />

            {/* Solo cuando el check está deshabilitado por el motivo, no cada
                vez que la VM no tiene pública: a quien ya la tiene, o a quien
                simplemente eligió no ponerla, este cartel no le dice nada. */}
            {!form.public_ip && netOptions.data?.public_ip.reason === 'trial' && (
              <Alert severity="info" sx={{ mt: 1 }}>{t('vms.wizard.trialNoIp')}</Alert>
            )}
            {/* El operador apagó la oferta: acá importa MÁS que en el alta,
                porque esta VM ya existe y su dueño puede estar intentando
                agregarle la pública justo ahora. Sin este cartel, el check
                aparece deshabilitado y sin explicación. */}
            {!form.public_ip && netOptions.data?.public_ip.reason === 'disabled' && (
              <Alert severity="info" sx={{ mt: 1 }}>{t('vms.wizard.dedicatedIpDisabled')}</Alert>
            )}

            {/* El dueño es una cuenta de prueba. Los carteles de arriba no
                cubren este caso: se calculan para QUIEN MIRA, y a un
                administrador nunca le aparecen. Este sale del preview, que
                pregunta por el dueño. */}
            {p?.excepcion_trial_ip?.necesaria && !p.excepcion_trial_ip.disponible && (
              <Alert severity="info" sx={{ mt: 1 }}>{t('vms.trialException.noPermission')}</Alert>
            )}
            {requiereConsentimiento && (
              <Alert severity="warning" sx={{ mt: 1 }}>
                <Trans k="vms.trialException.owner" c={{ b: <b /> }} v={{ email: vm.owner.email }} />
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
          </Box>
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
                <Table size="small">
                  <TableBody>
                    <TableRow>
                      <TableCell sx={{ width: 180 }}>{t('common.cost')}</TableCell>
                      <TableCell>
                        <Trans k="vms.edit.rateChange" c={{ b: <b /> }}
                          v={{ before: precio(p.tarifa.antes_por_hora), after: precio(p.tarifa.despues_por_hora), unit: etiqueta }} />
                        <Typography variant="caption" color="text.secondary" display="block">
                          {equivalencia(p.tarifa.despues_por_hora)}
                        </Typography>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>{t('common.size')}</TableCell>
                      <TableCell>
                        {p.recursos.vcpus} vCPU · {p.recursos.memory_mb} MB · {p.recursos.disk_gb} GB
                        {p.a_medida
                          ? <Chip size="small" sx={{ ml: 1 }} variant="outlined" label={t('vms.edit.customShort')} />
                          : <Chip size="small" sx={{ ml: 1 }} variant="outlined" label={p.plan?.name} />}
                      </TableCell>
                    </TableRow>
                    {p.red.cambia && (
                      <TableRow>
                        <TableCell>{t('vms.wizard.network')}</TableCell>
                        <TableCell>
                          {p.red.tenia_publica ? t('vms.edit.withPublicIp') : t('vms.edit.privateOnly')}
                          {' → '}
                          <b>{p.red.tendra_publica ? t('vms.edit.withPublicIp') : t('vms.edit.privateOnly')}</b>
                          <Typography variant="caption" color="text.secondary" display="block">
                            {t('vms.edit.appliesOnBoot')}
                          </Typography>
                        </TableCell>
                      </TableRow>
                    )}
                    {p.renombra && (
                      <TableRow>
                        <TableCell>{t('plans.name')}</TableCell>
                        <TableCell><code>{p.renombra.de}</code> → <code>{p.renombra.a}</code></TableCell>
                      </TableRow>
                    )}
                  </TableBody>
                </Table>

                {/* Lo menos evidente del cambio de red: quitar la IP pública
                    borra los forwards —sin dirección pública no hay nada que
                    publicar— y ponerla sortea el puerto de acceso. */}
                {p.red.cambia && p.puertos.length > 0 && (
                  <>
                    <Typography variant="subtitle2">{t('common.ports')}</Typography>
                    <Table size="small">
                      <TableBody>
                        {p.puertos.map((pf, i) => (
                          <TableRow key={pf.id ?? `n${i}`}>
                            <TableCell sx={{ width: 180 }}>
                              <code>{pf.public_port ?? pf.private_port}/{pf.protocol}</code>
                              {pf.label && <Typography variant="caption" color="text.secondary" display="block">{pf.label}</Typography>}
                            </TableCell>
                            <TableCell>{pf.efecto}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </>
                )}
              </Stack>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        {/* Un botón deshabilitado sin explicación es el bug que este diálogo ya
            arregló para todo lo demás. */}
        {requiereConsentimiento && !excepcionTrial && (
          <Typography variant="caption" color="text.secondary" sx={{ mr: 'auto', ml: 1 }}>
            {t('vms.trialException.needsConsent')}
          </Typography>
        )}
        <Button onClick={onClose} disabled={guardar.isPending}>{t('common.actions.cancel')}</Button>
        <Button variant="contained" disabled={!puedeGuardar} onClick={() => { setError(null); guardar.mutate() }}>
          {guardar.isPending ? t('common.state.applying') : t('common.actions.apply')}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
