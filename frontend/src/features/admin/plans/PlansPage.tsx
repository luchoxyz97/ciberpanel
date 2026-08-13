import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, Card, CardContent, Table, TableBody, TableCell,
  TableHead, TableRow, IconButton, Dialog, DialogTitle, DialogContent, DialogActions,
  TextField, MenuItem, Grid2 as Grid, Alert, Chip, Switch, FormControlLabel, Tooltip, Divider
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import EditIcon from '@mui/icons-material/EditOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import { plansApi, billingApi, settingsApi, type Plan, type BillingSettings } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { usePanelName, usePublicSettings, PANEL_NAME_QUERY_KEY } from '../../../app/usePanelName'
import { DECIMALES_TARIFA, PERIODOS, type Periodo } from '../../../shared/constants'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { errorMessage } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { PageHeader } from '../../../shared/PageHeader'
import { gb } from '../../../shared/format'
import { aTarifaHoraria, montoEnUnidad } from '../../../shared/tarifas'
import { useUnidadDePrecio } from '../../../shared/useUnidadDePrecio'
import { qk } from '../../../shared/queryKeys'
import { useFormato } from '../../../i18n/format'
import { useT } from '../../../i18n/t'
import { Trans } from '../../../i18n/Trans'

/**
 * Los precios por unidad de una VM a medida. Se editan juntos y se convierten
 * juntos, así que la lista vive en una constante: sumar uno y olvidarse de la
 * conversión lo dejaría guardándose en horas mientras los otros cuatro se
 * guardan en la unidad de venta, y ese precio saldría 730 veces más caro.
 */
const CAMPOS_TARIFA = [
  'price_per_vcpu_hour',
  'price_per_gb_ram_hour',
  'price_per_gb_disk_hour',
  'price_per_public_ip_hour',
  'price_per_vpn_network_hour'
] as const
type CampoTarifa = typeof CAMPOS_TARIFA[number]
type Tarifas = Record<CampoTarifa, string>

const TARIFAS_VACIAS = Object.fromEntries(CAMPOS_TARIFA.map((c) => [c, ''])) as Tarifas

/**
 * Los dos precios del diálogo se escriben en la UNIDAD DE VENTA del panel
 * (`billing_settings.price_unit`), no en meses: por eso ya no se llaman
 * `*_month`. Lo que se guarda sigue siendo la tarifa horaria.
 *
 * `price_per_public_ip_amount` es string y arranca vacío porque tiene TRES
 * estados, no dos: vacío = «este plan no opina, seguí el precio global» (se
 * guarda `null`), y `0` = «en este plan la IP va incluida». Con un número a
 * secas las dos cosas serían el mismo 0 y subir el precio global no alcanzaría a
 * ningún plan.
 */
const EMPTY = {
  name: '', description: '', vcpus: 2, memory_mb: 4096, disk_gb: 40,
  price_per_amount: 10, price_per_public_ip_amount: '' as string | number,
  enabled: true, trial_allowed: true, sort_order: 0
}

export function PlansPage () {
  const t = useT()
  const qc = useQueryClient()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('plans.manage')
  const canPrice = hasPermission('billing.manage')

  const [editing, setEditing] = useState<Plan | null>(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [deleting, setDeleting] = useState<Plan | null>(null)
  const { setToast, toast } = useToast()
  const { conMoneda, credito, monto } = useFormato()
  const { unidad, etiqueta, precio, equivalencia, valor } = useUnidadDePrecio()
  const [error, setError] = useState<string | null>(null)

  const plans = useQuery({ queryKey: qk.plans, queryFn: plansApi.list, staleTime: CATALOGO_STALE_MS })
  const settings = useQuery({ queryKey: qk.billingSettings, queryFn: billingApi.settings, staleTime: CATALOGO_STALE_MS })

  const [priceForm, setPriceForm] = useState<Partial<BillingSettings>>({})
  useEffect(() => { if (settings.data) setPriceForm(settings.data) }, [settings.data])

  /**
   * Los precios por unidad se editan como TEXTO y en la unidad de venta, no
   * como número derivado de la tarifa horaria.
   *
   * Derivarlos en cada tecla hacía que escribir «0,» se convirtiera a 0 y
   * volviera como «0», comiéndose la coma antes de poder escribir el decimal.
   * Se guardan tal cual se escriben y se convierten una sola vez, al guardar.
   */
  const [tarifas, setTarifas] = useState<Tarifas>(TARIFAS_VACIAS)
  useEffect(() => {
    if (!settings.data) return
    const u = settings.data.price_unit ?? 'month'
    setTarifas(Object.fromEntries(
      CAMPOS_TARIFA.map((c) => [c, String(montoEnUnidad(Number(settings.data![c]) || 0, u))])
    ) as Tarifas)
  }, [settings.data])

  /**
   * La unidad que está eligiendo el formulario, que puede no ser la guardada.
   *
   * Las etiquetas de los cinco campos van con ESTA y no con la del hook: si no,
   * cambiar el selector reescribiría los números y dejaría los rótulos diciendo
   * la unidad anterior, que es la peor combinación posible.
   */
  const unidadForm: Periodo = priceForm.price_unit ?? 'month'
  const etiquetaForm = t(`common.period.per.${unidadForm}`)

  /**
   * Cambiar la unidad reescribe los precios EN PANTALLA, sin tocar lo que valen.
   *
   * Es la demostración en vivo de lo único que hay que entender de este campo:
   * «0,0034 por hora» pasa a decir «2,50 por mes» y nadie pagó ni cobró un peso
   * de más. Dejar los números como estaban al cambiar la unidad sería lo
   * contrario — multiplicaría el precio por 730 sin avisar.
   */
  function cambiarUnidad (nueva: Periodo) {
    setTarifas(Object.fromEntries(
      CAMPOS_TARIFA.map((c) => [c, String(montoEnUnidad(aTarifaHoraria(Number(tarifas[c]) || 0, unidadForm), nueva))])
    ) as Tarifas)
    setPriceForm({ ...priceForm, price_unit: nueva })
  }

  const campoTarifa = (campo: CampoTarifa, label: string, ayuda?: string) => (
    <TextField fullWidth type="number" label={label} helperText={ayuda}
      value={tarifas[campo]}
      onChange={(e) => setTarifas({ ...tarifas, [campo]: e.target.value })} />
  )

  const panelName = usePanelName()
  const publicSettings = usePublicSettings()
  const [panelForm, setPanelForm] = useState(panelName)
  useEffect(() => { setPanelForm(panelName) }, [panelName])
  const [emailForm, setEmailForm] = useState('')
  useEffect(() => { setEmailForm(publicSettings.data?.support_email || '') }, [publicSettings.data])

  const onError = (e: unknown) => setError(errorMessage(e))
  const invalidate = () => qc.invalidateQueries({ queryKey: qk.plans })

  const save = useMutation({
    mutationFn: () => {
      // Se escribe en la unidad de venta, que es como se piensa un plan; lo que
      // se guarda es SIEMPRE el precio por hora, que es la unidad real de cobro.
      //
      // `DECIMALES_TARIFA` y no seis: escribir en una unidad grande DIVIDE
      // para llegar a la horaria, y con seis decimales «5 por mes» se guardaba
      // 0,006849 y volvía a la pantalla como 4,999770.
      const body = {
        name: form.name,
        description: form.description || null,
        vcpus: form.vcpus,
        memory_mb: form.memory_mb,
        disk_gb: form.disk_gb,
        price_per_hour: Number(aTarifaHoraria(form.price_per_amount, unidad).toFixed(DECIMALES_TARIFA)),
        // Vacío va como `null`, no como 0: el backend distingue «seguí al
        // global» de «la IP va incluida» y el formulario tiene que hacer lo
        // mismo, o mandar 0 dejaría al plan regalando la IP sin que nadie lo
        // haya pedido.
        price_per_public_ip_hour: form.price_per_public_ip_amount === ''
          ? null
          : Number(aTarifaHoraria(Number(form.price_per_public_ip_amount), unidad).toFixed(DECIMALES_TARIFA)),
        enabled: form.enabled,
        trial_allowed: form.trial_allowed,
        sort_order: form.sort_order
      }
      return editing ? plansApi.update(editing.id, body) : plansApi.create(body)
    },
    onSuccess: () => {
      setEditing(null); setCreating(false); invalidate()
      setToast(editing ? t('plans.toast.updated') : t('plans.toast.created'))
    },
    onError
  })

  const remove = useMutation({
    mutationFn: (id: number) => plansApi.remove(id),
    onSuccess: () => { setDeleting(null); invalidate(); setToast(t('plans.toast.deleted')) },
    onError
  })

  // El nombre del panel. Al guardarlo se invalida `panel-name`, que tiene
  // `staleTime: Infinity` (ver usePanelName): sin esa invalidación explícita, la
  // barra superior seguiría mostrando el nombre viejo hasta recargar la página.
  const savePanelName = useMutation({
    mutationFn: () => settingsApi.update({
      panel_name: panelForm.trim(),
      // Vacío se manda como `null`: es lo que hace que la pantalla de cuenta
      // suspendida muestre el texto genérico en vez de un enlace a la nada.
      support_email: emailForm.trim() || null
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: PANEL_NAME_QUERY_KEY })
      // Y también la clave de la pantalla de Ajustes, que edita ESTA MISMA fila.
      // Sin esto, el `staleTime: 30_000` del cliente le servía a Ajustes el
      // nombre viejo desde la caché, el formulario se hidrataba con él y guardar
      // ahí lo reescribía encima del que se acababa de poner acá.
      qc.invalidateQueries({ queryKey: qk.appSettings })
      setToast(t('plans.settingsSaved'))
    },
    onError
  })

  const savePrices = useMutation({
    // Los cinco precios por unidad se convierten a tarifa horaria acá y no en
    // cada `onChange`: es el único momento en que el valor deja de ser lo que
    // alguien está escribiendo y pasa a ser lo que se guarda.
    mutationFn: () => billingApi.updateSettings({
      ...priceForm,
      ...Object.fromEntries(CAMPOS_TARIFA.map((c) => [
        c, Number(aTarifaHoraria(Number(tarifas[c]) || 0, unidadForm).toFixed(DECIMALES_TARIFA))
      ]))
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.billingSettings })
      // Y la de la pantalla de recarga, que es OTRA clave: sin esto, el
      // superadmin apaga la pasarela, entra a /creditos y sigue viendo el botón
      // de comprar hasta que venza el `staleTime` global de 30 s.
      qc.invalidateQueries({ queryKey: qk.paymentMethods })
      setToast(t('plans.toast.pricesSaved'))
    },
    onError
  })

  function openEdit (plan: Plan) {
    setEditing(plan)
    setForm({
      name: plan.name,
      description: plan.description || '',
      vcpus: plan.vcpus,
      memory_mb: plan.memory_mb,
      disk_gb: plan.disk_gb,
      // `montoEnUnidad` y no la multiplicación pelada: esto no es display sino
      // el valor que se REESCRIBE al guardar, y `hourly * horas` devuelve
      // 5,000000023 donde alguien había escrito 5.
      price_per_amount: montoEnUnidad(plan.price_per_hour, unidad),
      // El camino inverso del guardado: `null` vuelve a ser el campo vacío, o
      // sea «sigue al global».
      price_per_public_ip_amount: plan.price_per_public_ip_hour === null
        ? ''
        : montoEnUnidad(plan.price_per_public_ip_hour, unidad),
      enabled: plan.enabled,
      trial_allowed: plan.trial_allowed,
      sort_order: plan.sort_order
    })
  }

  const globalIpHora = settings.data?.price_per_public_ip_hour ?? 0
  const globalIpEnUnidad = montoEnUnidad(globalIpHora, unidad)

  const dialogOpen = creating || Boolean(editing)

  return (
    <Box>
      <PageHeader title={t('plans.title')}>
        {canManage && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => { setForm(EMPTY); setCreating(true) }}>
            {t('plans.createPlan')}
          </Button>
        )}
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      <Alert severity="info" sx={{ mb: 2 }}>
        <Trans k="plans.priceNotice" c={{ b: <b /> }} />
      </Alert>

      <Card sx={{ mb: 3 }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t('plans.plan')}</TableCell>
              <TableCell>{t('plans.resources')}</TableCell>
              <TableCell align="right">{t('plans.priceIn', { unit: etiqueta })}</TableCell>
              <TableCell align="right">{t('plans.publicIp')}</TableCell>
              <TableCell>{t('plans.status')}</TableCell>
              {canManage && <TableCell align="right" />}
            </TableRow>
          </TableHead>
          <TableBody>
            {(plans.data || []).map((p) => (
              <TableRow key={p.id} hover>
                <TableCell>
                  <Typography variant="body2" fontWeight={500}>{p.name}</Typography>
                  <Typography variant="caption" color="text.secondary">{p.description}</Typography>
                </TableCell>
                <TableCell>
                  {p.vcpus} vCPU · {gb(p.memory_mb)} GB RAM · {p.disk_gb} GB
                </TableCell>
                {/* El precio en la unidad de venta, y debajo la referencia en
                    otra cadencia: quien vende por minuto igual tiene que poder
                    ver de un vistazo cuánto sale el mes. */}
                <TableCell align="right">
                  <b>{precio(p.price_per_hour)}</b>
                  <Typography variant="caption" color="text.secondary" display="block">
                    {equivalencia(p.price_per_hour)}
                  </Typography>
                </TableCell>
                <TableCell align="right">
                  {p.price_per_public_ip_hour === null
                    ? <Typography variant="caption" color="text.secondary">{t('plans.followsGlobal', { price: precio(p.effective_public_ip_price_per_hour) })}</Typography>
                    : <b>{precio(p.effective_public_ip_price_per_hour)}</b>}
                </TableCell>
                <TableCell>
                  <Chip size="small" variant="outlined" label={p.enabled ? 'activo' : 'deshabilitado'}
                    color={p.enabled ? 'success' : 'default'} />
                </TableCell>
                {canManage && (
                  <TableCell align="right">
                    <IconButton size="small" onClick={() => openEdit(p)} aria-label={t('plans.edit')}><EditIcon fontSize="small" /></IconButton>
                    <Tooltip title={t('plans.deleteHint')}>
                      <IconButton size="small" onClick={() => setDeleting(p)} aria-label={t('plans.delete')}>
                        <DeleteIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                )}
              </TableRow>
            ))}
            {plans.data?.length === 0 && (
              <TableRow><TableCell colSpan={6}>
                <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>{t('plans.empty')}</Typography>
              </TableCell></TableRow>
            )}
          </TableBody>
        </Table>
      </Card>

      {/* Comparte pantalla con los precios porque comparte permiso y naturaleza:
          son los ajustes globales que solo el superadmin toca. Una página propia
          para un único campo sería un ítem más en el menú por un texto. */}
      {canPrice && (
        <Card sx={{ mb: 3 }}>
          <CardContent>
            <Typography variant="subtitle1" fontWeight={500}>{t('plans.identity')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {t('plans.identityHelp')} {t('plans.identityHelp2')}
            </Typography>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'flex-start' }}>
              <TextField size="small" label={t('plans.panelName')} sx={{ minWidth: 260 }}
                value={panelForm} onChange={(e) => setPanelForm(e.target.value)} />
              <TextField size="small" label={t('plans.contactEmail')} type="email" sx={{ minWidth: 260 }}
                placeholder={t('plans.contactPlaceholder')} value={emailForm}
                onChange={(e) => setEmailForm(e.target.value)} />
              <Button variant="contained" disabled={!panelForm.trim() || savePanelName.isPending}
                onClick={() => savePanelName.mutate()} sx={{ mt: { sm: 0.25 } }}>{t('common.actions.save')}</Button>
            </Stack>
          </CardContent>
        </Card>
      )}

      {canPrice && (
        <Card>
          <CardContent>
            <Typography variant="subtitle1" fontWeight={500}>{t('plans.unitPrices')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              <Trans k="plans.unitPricesHelp" c={{ b: <b /> }}
                v={{ custom: t('plans.custom'), publicIp: t('plans.publicIp'), besides: t('plans.besidesPlan') }} />
            </Typography>
            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                {campoTarifa('price_per_vcpu_hour', t('plans.perVcpu', { unit: etiquetaForm }))}
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                {campoTarifa('price_per_gb_ram_hour', t('plans.perGbRam', { unit: etiquetaForm }))}
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                {campoTarifa('price_per_gb_disk_hour', t('plans.perGbDisk', { unit: etiquetaForm }))}
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                {campoTarifa('price_per_public_ip_hour', t('plans.perPublicIp', { unit: etiquetaForm }), t('plans.besidesPlanHint'))}
              </Grid>
              {/* Se cobra por RED, no por integrante ni por máquina alcanzada:
                  lo que reserva un bloque del rango y escribe en el kernel del
                  host es la red. Faltaba este campo, así que el precio quedaba
                  en 0 sin que nadie tuviera cómo cambiarlo desde el panel. */}
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                {campoTarifa('price_per_vpn_network_hour', t('plans.perVpnNetwork', { unit: etiquetaForm }), t('plans.vpnPerNetworkHint'))}
              </Grid>
            </Grid>

            <Divider sx={{ my: 2.5 }} />

            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField fullWidth label={t('plans.currencyName')} value={priceForm.currency ?? ''}
                  onChange={(e) => setPriceForm({ ...priceForm, currency: e.target.value })} />
              </Grid>
              {/* De qué lado va no se puede deducir del texto: «€» va detrás en
                  casi toda Europa y «AR$» mide tres caracteres. Es una decisión,
                  así que es un campo. La vista previa evita tener que guardar
                  para ver cómo queda. */}
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField select fullWidth label={t('plans.currencyPosition')}
                  helperText={t('plans.currencyPositionHint', {
                    example: conMoneda(1234.5, priceForm.currency, priceForm.currency_position ?? 'suffix')
                  })}
                  value={priceForm.currency_position ?? 'suffix'}
                  onChange={(e) => setPriceForm({ ...priceForm, currency_position: e.target.value as 'prefix' | 'suffix' })}>
                  <MenuItem value="suffix">{t('plans.currencySuffix')}</MenuItem>
                  <MenuItem value="prefix">{t('plans.currencyPrefix')}</MenuItem>
                </TextField>
              </Grid>
              {/* La unidad de venta va con la moneda y no en una pantalla
                  aparte: es la misma decisión —cómo se escribe un importe en
                  este panel— y se toma junto con ella. */}
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField select fullWidth label={t('plans.priceUnit')}
                  helperText={t('plans.priceUnitHint')}
                  value={unidadForm}
                  onChange={(e) => cambiarUnidad(e.target.value as Periodo)}>
                  {PERIODOS.map((u) => (
                    <MenuItem key={u} value={u}>{t(`common.period.per.${u}`)}</MenuItem>
                  ))}
                </TextField>
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField fullWidth type="number" label={t('plans.suspendBelow')}
                  helperText={t('plans.suspendBelowHint')}
                  value={priceForm.suspend_below ?? ''}
                  onChange={(e) => setPriceForm({ ...priceForm, suspend_below: Number(e.target.value) })} />
              </Grid>
            </Grid>

            <Divider sx={{ my: 2.5 }} />

            {/* La conversión a PLATA. Está separada de los precios por unidad
                porque contesta otra pregunta: aquellos dicen cuántos créditos
                cuesta un recurso, esto dice cuántos pesos cuesta un crédito.
                Confundir las dos monedas es el error caro de esta pantalla, y
                por eso el ejemplo de abajo muestra un plan real convertido. */}
            <Typography variant="subtitle1" fontWeight={500}>{t('plans.topupTitle')}</Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
              {t('plans.topupHelp')}
            </Typography>
            {/* Va ARRIBA del precio a propósito: si el panel no cobra por
                pasarela, el precio del crédito no deja de importar -el pedido
                manual lo usa para convertir- pero deja de ser lo primero que hay
                que decidir. */}
            <Grid container spacing={2} sx={{ mb: 2 }}>
              <Grid size={{ xs: 12, sm: 6, md: 4 }}>
                <TextField fullWidth select label={t('plans.topupMode')}
                  helperText={t('plans.topupModeHint')}
                  value={priceForm.topup_mode ?? 'gateway'}
                  onChange={(e) => setPriceForm({ ...priceForm, topup_mode: e.target.value as BillingSettings['topup_mode'] })}>
                  <MenuItem value="gateway">{t('plans.topupMode.gateway')}</MenuItem>
                  <MenuItem value="manual">{t('plans.topupMode.manual')}</MenuItem>
                </TextField>
              </Grid>
              {(priceForm.topup_mode ?? 'gateway') === 'manual' && (
                <Grid size={{ xs: 12, md: 8 }}>
                  <TextField fullWidth multiline minRows={2} label={t('plans.manualInstructions')}
                    helperText={t('plans.manualInstructionsHint')}
                    value={priceForm.manual_topup_instructions ?? ''}
                    onChange={(e) => setPriceForm({ ...priceForm, manual_topup_instructions: e.target.value })} />
                </Grid>
              )}
            </Grid>

            {/* Avisos del modo, en orden de qué tan caro es no verlos. */}
            {(priceForm.topup_mode ?? 'gateway') === 'manual' && (
              <Alert severity="warning" sx={{ mb: 2 }}>{t('plans.topupModeManualWarning')}</Alert>
            )}
            {/* Contra `emailForm` y no contra lo que devolvió el servidor: el
                correo de soporte se edita en ESTA misma pantalla, y el aviso
                tiene que reaccionar a lo que hay escrito ahora. */}
            {(priceForm.topup_mode ?? 'gateway') === 'manual' && !emailForm.trim() && (
              <Alert severity="warning" sx={{ mb: 2 }}>{t('plans.topupNoSupportEmail')}</Alert>
            )}

            <Grid container spacing={2}>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField fullWidth type="number" label={t('plans.creditPrice')}
                  helperText={t('plans.creditPriceHint', { currency: priceForm.payment_currency || 'ARS' })}
                  value={priceForm.credit_price ?? ''}
                  onChange={(e) => setPriceForm({ ...priceForm, credit_price: Number(e.target.value) })} />
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField fullWidth label={t('plans.paymentCurrency')}
                  helperText={t('plans.paymentCurrencyHint')}
                  value={priceForm.payment_currency ?? ''}
                  onChange={(e) => setPriceForm({ ...priceForm, payment_currency: e.target.value.toUpperCase().slice(0, 3) })} />
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField fullWidth type="number" label={t('plans.minTopup')}
                  helperText={t('plans.zeroMeansNoLimit')}
                  value={priceForm.min_topup_credits ?? ''}
                  onChange={(e) => setPriceForm({ ...priceForm, min_topup_credits: Number(e.target.value) })} />
              </Grid>
              <Grid size={{ xs: 12, sm: 6, md: 3 }}>
                <TextField fullWidth type="number" label={t('plans.maxTopup')}
                  helperText={t('plans.zeroMeansNoLimit')}
                  value={priceForm.max_topup_credits ?? ''}
                  onChange={(e) => setPriceForm({ ...priceForm, max_topup_credits: Number(e.target.value) })} />
              </Grid>
            </Grid>

            {/* Un cero de más en `credit_price` vende barato TODO el catálogo y
                no hay forma de que el panel lo valide. Lo único que lo hace
                evidente es ver un plan real convertido, así que va acá. */}
            {(priceForm.credit_price ?? 0) > 0 && plans.data && plans.data.length > 0 && (
              <Alert severity="info" sx={{ mt: 2 }}>
                {t('plans.creditPriceExample', {
                  plan: plans.data[0].name,
                  credits: precio(plans.data[0].price_per_hour),
                  unit: etiqueta,
                  money: `${monto(valor(plans.data[0].price_per_hour) * (priceForm.credit_price ?? 0))} ${priceForm.payment_currency || 'ARS'}`
                })}
              </Alert>
            )}

            {/* Dos textos distintos para la misma condición, porque el problema
                NO es el mismo. Con el cobro por pasarela apagado, el precio en
                cero es coherente. Con la pasarela encendida es una contradicción
                silenciosa: elegiste cobrar, el panel no cobra igual, y el
                usuario ve el pedido manual sin entender por qué. */}
            {(priceForm.credit_price ?? 0) <= 0 && (
              <Alert severity="warning" sx={{ mt: 2 }}>
                {(priceForm.topup_mode ?? 'gateway') === 'gateway'
                  ? t('plans.creditPriceZeroWithGateway')
                  : t('plans.creditPriceZero')}
              </Alert>
            )}

            <Button variant="contained" sx={{ mt: 2 }} disabled={savePrices.isPending}
              onClick={() => savePrices.mutate()}>
              {t('plans.savePrices')}
            </Button>
          </CardContent>
        </Card>
      )}

      <Dialog open={dialogOpen} onClose={() => { setCreating(false); setEditing(null) }} fullWidth maxWidth="sm">
        <DialogTitle>{editing ? t('plans.editTitle', { name: editing.name }) : t('plans.newPlan')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <TextField fullWidth label={t('plans.name')} value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <TextField fullWidth label={t('plans.description')} value={form.description}
              helperText={t('plans.descriptionHint')}
              onChange={(e) => setForm({ ...form, description: e.target.value })} />
            <Grid container spacing={2}>
              <Grid size={4}>
                <TextField fullWidth type="number" label={t('vms.detail.vcpus')} value={form.vcpus}
                  onChange={(e) => setForm({ ...form, vcpus: Number(e.target.value) })} />
              </Grid>
              <Grid size={4}>
                <TextField fullWidth type="number" label={t('plans.ramMb')} value={form.memory_mb}
                  onChange={(e) => setForm({ ...form, memory_mb: Number(e.target.value) })} />
              </Grid>
              <Grid size={4}>
                <TextField fullWidth type="number" label={t('plans.diskGb')} value={form.disk_gb}
                  onChange={(e) => setForm({ ...form, disk_gb: Number(e.target.value) })} />
              </Grid>
            </Grid>
            <TextField fullWidth type="number" label={t('plans.priceIn', { unit: etiqueta })} value={form.price_per_amount}
              helperText={t('plans.priceStoredAs', {
                hour: credito(aTarifaHoraria(form.price_per_amount, unidad)),
                minute: credito(aTarifaHoraria(form.price_per_amount, unidad) / 60)
              })}
              onChange={(e) => setForm({ ...form, price_per_amount: Number(e.target.value) })} />
            {/* La IP pública se cobra APARTE del plan: el plan pone el cómputo y
                la IPv4 es un recurso escaso e independiente. Este campo solo
                existe para pisar el precio global en este plan; dejarlo vacío
                es lo normal. */}
            {/* El `placeholder` va con la escala del crédito pero SIN `credito()`:
                vive adentro de un `type="number"`, y el separador del idioma
                pondría «8,000000», que es justo lo que ese input rechaza. Misma
                razón por la que no se formatea un `value` (ver `format.ts`). */}
            <TextField fullWidth type="number" label={t('plans.publicIpIn', { unit: etiqueta })}
              placeholder={String(globalIpEnUnidad)}
              value={form.price_per_public_ip_amount}
              helperText={form.price_per_public_ip_amount === ''
                ? t('plans.ipEmptyHint', { price: credito(globalIpEnUnidad), unit: etiqueta })
                : t('plans.ipOverrideHint', { hour: credito(aTarifaHoraria(Number(form.price_per_public_ip_amount), unidad)) })}
              onChange={(e) => setForm({ ...form, price_per_public_ip_amount: e.target.value })} />
            <TextField fullWidth type="number" label={t('plans.order')} value={form.sort_order}
              helperText={t('plans.orderHint')}
              onChange={(e) => setForm({ ...form, sort_order: Number(e.target.value) })} />
            <FormControlLabel
              control={<Switch checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />}
              label={t('plans.available')}
            />
            {/* Con ayuda al lado, a diferencia del de arriba, porque los dos
                interruptores se leen parecido y hacen cosas distintas: aquel saca
                el plan del catálogo, este lo deja a la vista pero sin poder
                elegirse. Sin el texto, la diferencia hay que adivinarla. */}
            <FormControlLabel
              sx={{ alignItems: 'flex-start', ml: 0 }}
              control={
                <Switch checked={form.trial_allowed}
                  onChange={(e) => setForm({ ...form, trial_allowed: e.target.checked })} />
              }
              label={
                <Box sx={{ pt: 1 }}>
                  <Typography variant="body2">{t('plans.trialAllowed')}</Typography>
                  <Typography variant="caption" color="text.secondary">{t('plans.trialAllowedHint')}</Typography>
                </Box>
              }
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setCreating(false); setEditing(null) }}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={!form.name || save.isPending} onClick={() => save.mutate()}>
            {editing ? t('common.actions.save') : t('common.actions.create')}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleting)}
        title={t('plans.deleteTitle')}
        confirmLabel={t('common.actions.delete')}
        loading={remove.isPending}
        message={t('plans.deleteBody', { name: deleting?.name || '' })}
        onConfirm={() => remove.mutate(deleting!.id)}
        onClose={() => setDeleting(null)}
      />

      {toast}
    </Box>
  )
}
