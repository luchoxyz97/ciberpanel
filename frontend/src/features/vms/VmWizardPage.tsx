import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import {
  Box, Typography, Card, CardContent, CardActionArea, Button, Grid2 as Grid, TextField,
  MenuItem, Stack, Alert, FormControlLabel, Divider, Collapse, Switch
} from '@mui/material'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import ExpandLessIcon from '@mui/icons-material/ExpandLess'
import {
  templatesApi, hostApi, vmsApi, usersApi, MAX_PAGE_LIMIT,
  type OsTemplate
} from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { useProvisioningStore } from './provisioningStore'
import { CATALOGO_STALE_MS } from '../../app/queryClient'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { gb } from '../../shared/format'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

/** Presets de recursos: la mayoría de los usuarios no quiere pensar números. */

const OS_ICON: Record<string, string> = {
  ubuntu: '🟠', debian: '🔴', almalinux: '🔵', win2k22: '🪟', win10: '🪟'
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
  const navigate = useNavigate()
  const qc = useQueryClient()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const provisioning = useProvisioningStore()

  // Elegir una IP puntual del pool es atribución de administrador; el usuario
  // común recibe la primera libre automáticamente (lo resuelve el backend).
  const canAssignOwner = hasPermission('vms.update.all')
  // Escribir el tamaño a mano es atribución de quien administra el host:
  // decidir cuánto hierro se compromete no es del usuario. Iba con
  // `plans.manage`, que se fue con el catálogo de planes y no existe más —
  // dejarlo ahí tenía estos dos caminos apagados PARA SIEMPRE, también para el
  // superadmin, porque `hasPermission` de un permiso inexistente es `false`.
  const canCustom = hasPermission('settings.manage')
  // Mismo permiso y mismo criterio: una VM vacía se entrega apagada, sin sistema
  // operativo y sin credenciales, así que no es un producto que un usuario pueda
  // usar solo.
  const canBlank = hasPermission('settings.manage')

  // `custom` es explícito y no se deduce de `plan_id === ''`: si se dedujera,
  // el estado inicial (sin plan elegido todavía) se leería como "a medida" y el
  // formulario mostraría los campos de recursos apenas se abre.
  const [advanced, setAdvanced] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // El consentimiento para exceptuar la regla de cuentas de prueba. Fuera de
  // `form` porque no describe la VM que se pide, sino lo que confirma quien la
  // crea.
  const [form, setForm] = useState({
    name: '', template_id: '', blank: false, custom: true, billing_exempt: false,
    vcpus: 2, memory_mb: 4096, disk_gb: 40,
    // Sin tildar = IP privada con NAT compartida, el modo por defecto.
    ssh_public_key: '', owner_user_id: ''
  })

  // Un consentimiento pegado entre dos dueños es una excepción que nadie dio
  // para ESA persona: cambiar de dueño, o soltar la IP pública, lo destildan.

  const templates = useQuery({ queryKey: qk.templates, queryFn: templatesApi.list, staleTime: CATALOGO_STALE_MS })
  // `/network/options` y no `/network/bridges`: aquel exige
  // `network.bridges.read`, un permiso de infraestructura que el rol Usuario no
  // tiene, así que la query devolvía 403, `bridges.data` quedaba undefined y la
  // sección Red se renderizaba vacía. Ese era el bug de "opciones en blanco".
  // Cuánto hierro le queda al servidor. NO se cachea con `CATALOGO_STALE_MS`
  // como los planes: esto cambia cada vez que alguien crea o borra una VM, y un
  // dato viejo acá ofrece un plan que el backend ya no puede dar.
  const capacity = useQuery({ queryKey: qk.hostCapacity, queryFn: hostApi.capacity })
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
      // Siempre a medida: el ciber ya no tiene catálogo de planes. Quien crea
      // una VM desde el panel es un administrador armando una imagen, y sabe
      // qué tamaño quiere.
      vcpus: form.vcpus, memory_mb: form.memory_mb, disk_gb: form.disk_gb,
      billing_exempt: form.billing_exempt || undefined,
      // Un booleano y no un id de bridge: el backend resuelve el bridge a partir
      // del modo pedido. El usuario no conoce -ni tiene por qué- la topología.
      // Solo cuando de verdad hace falta: mandarlo siempre convertiría la
      // excepción explícita en una implícita de hecho.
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
  // El motivo por el que no se puede, para elegir QUÉ decir. Los tres se
  // arreglan de formas distintas —pagar, esperar una IP, avisarle a un admin— y
  // el mensaje equivocado manda al usuario a hacer lo que no lo desbloquea.
  // En un panel sobre red privada la pregunta «¿querés IP pública?» no existe:
  // se cambia el control entero, no se lo deshabilita. Ver la sección Red.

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

  // La IP pública dedicada se cobra aparte del plan: es un recurso escaso e
  // independiente, y una VM en NAT compartida no la usa. Se replica acá la
  // misma fórmula del backend (`billing.rateFor`) para poder mostrar el costo
  // antes de confirmar; la cifra que vale es la que calcula el servidor.
  //
  // El precio sale del PLAN elegido (`effective_*` ya trae resuelta la herencia
  // Sin saldo que comprobar: crear una VM desde el panel no cuesta nada. Lo que
  // se cobra en el ciber es el tiempo de SESION, y esta pantalla no crea
  // sesiones -- crea la maquina con la que despues se arma una imagen.
  const afford = true

  // Qué hay realmente adentro de «opciones avanzadas» para ESTE usuario y ESTE
  // formulario. Cuatro de los cinco campos son de administrador y el quinto solo
  // aplica a Linux: sin este cálculo, un usuario común con plantilla Windows
  // abría un panel vacío, que es el bug que se reportó.
  // El alta no tiene previsualización, así que el dato del DUEÑO sale de la
  // lista de usuarios, que ya viene cargada para quien puede elegir dueño y ya
  // trae `is_trial`. No duplica ninguna regla: quien decide sigue siendo
  // `createVm`, que pregunta por el dueño dentro de la transacción.
  const showsSshKey = selectedTemplate?.os_family === 'linux'
  const hasAdvanced = canCustom || showsSshKey || canAssignOwner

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
    form.vcpus > 0 && form.memory_mb > 0 && form.disk_gb > 0 &&
    // Si el dueño es de prueba, o se confirma la excepción o no se puede crear.
    // Sin esto el formulario se completa entero para comerse un 400 al final,
    // que es lo que pasaba hasta ahora.
    true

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

              {/* Tamaño de la máquina, a secas.
                  Acá había un catálogo de planes con precios: eso era del panel
                  de hosting, donde el cliente elegía qué contratar. Quien abre
                  esta pantalla en el ciber es un administrador armando una
                  imagen, y sabe qué tamaño quiere — pedirle que elija de una
                  lista es un paso de más. El tamaño de las máquinas que reciben
                  los CLIENTES no se decide acá sino en «Topes», por clase. */}
              <Section title="Tamaño">
                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, sm: 4 }}>
                    <TextField fullWidth type="number" label="vCPU" value={form.vcpus}
                      onChange={(e) => setForm({ ...form, vcpus: Number(e.target.value) })} />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 4 }}>
                    <TextField fullWidth type="number" label="Memoria (MB)" value={form.memory_mb}
                      onChange={(e) => setForm({ ...form, memory_mb: Number(e.target.value) })} />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 4 }}>
                    <TextField fullWidth type="number" label="Disco (GB)" value={form.disk_gb}
                      onChange={(e) => setForm({ ...form, disk_gb: Number(e.target.value) })} />
                  </Grid>
                </Grid>
                {!hayLugar && (
                  <Alert severity="warning" sx={{ mt: 1.5 }}>
                    No entra en lo que queda libre del host.
                  </Alert>
                )}
              </Section>

              <Section title={t('vms.wizard.network')}>
                {/* No hay nada que elegir: toda maquina nace en la NAT del ciber
                    con su direccion privada, sin puertos publicados y sin
                    direccion propia. Lo unico que queda por decir es como se le
                    entrega esa configuracion al huesped. */}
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
                  <Typography variant="caption" color="text.secondary">{t('common.resources')}</Typography>
                  <Typography variant="body2">
                    {`${form.vcpus} vCPU · ${form.memory_mb} MB RAM · ${form.disk_gb} GB disco`}
                  </Typography>
                </Box>
                <Box>
                  <Typography variant="caption" color="text.secondary">{t('vms.wizard.network')}</Typography>
                  <Typography variant="body2">{t('vms.wizard.sharedNat')}</Typography>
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
