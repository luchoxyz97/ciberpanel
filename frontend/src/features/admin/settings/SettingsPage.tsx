import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, AlertTitle, Box, Button, Card, CardContent, Chip, FormControlLabel,
  Stack, Switch, Tab, Tabs, TextField, Typography
} from '@mui/material'
import MailIcon from '@mui/icons-material/MailOutline'
import SendIcon from '@mui/icons-material/SendOutlined'
import ShieldIcon from '@mui/icons-material/ShieldOutlined'
import { settingsApi } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { qk } from '../../../shared/queryKeys'
import { PANEL_NAME_QUERY_KEY } from '../../../app/usePanelName'
import { PageHeader } from '../../../shared/PageHeader'
import { PanelBrand } from '../../../shared/PanelBrand'
import { useDebounced } from '../../../shared/useDebounced'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { useToast } from '../../../shared/useToast'
import { errorMessage } from '../../../shared/errorMessage'
import { useT } from '../../../i18n/t'
import { EditorDePlantillas } from './EditorDePlantillas'
import { useFormato } from '../../../i18n/format'

/**
 * Ajustes del panel: identidad, registro, correo saliente y plantillas.
 *
 * Esta pantalla **no existía** aunque el permiso `settings.manage` sí, así que
 * el nombre del panel y el correo de soporte solo se podían cambiar por SQL.
 */
export function SettingsPage () {
  const t = useT()
  const { fecha } = useFormato()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()
  const email = useAuthStore((s) => s.user?.email)

  const [tab, setTab] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // El modo de operación es la primera decisión de una instalación, así que va
  // primero. Solo lo puede cambiar quien tenga `network.mode.manage`.
  /**
   * Dos pestañas, y las dos son configuración del PANEL.
   *
   * Acá vivían además el reparto del hierro, los paquetes de tiempo y cómo se
   * cobra — o sea, el negocio — y esta pantalla terminó siendo 511 líneas
   * haciendo cuatro cosas sin relación entre sí. Cambiar el nombre del panel no
   * se parece en nada a cambiar cuánto sale una hora, y tenerlos en el mismo
   * lugar obligaba a leer las dos cosas para encontrar una.
   *
   * Ahora cada funcionalidad tiene su entrada en el menú: `/admin/tiempo` y
   * `/admin/capacidad`. Acá queda lo que de verdad es un ajuste.
   */
  const pestañas = [
    { key: 'general', label: t('admin.settings.title') },
    { key: 'plantillas', label: t('admin.templates.title') }
  ]
  // Sin elección previa se abre la primera que exista. No se puede fijar en el
  // `useState` porque la lista depende de los permisos, que llegan después.
  const pestañaActual = tab && pestañas.some((p) => p.key === tab) ? tab : pestañas[0].key

  const ajustes = useQuery({ queryKey: qk.appSettings, queryFn: settingsApi.get })
  const smtp = useQuery({ queryKey: qk.smtpStatus, queryFn: settingsApi.smtp })
  const captcha = useQuery({ queryKey: qk.captchaStatus, queryFn: settingsApi.captcha })

  const [form, setForm] = useState({
    panel_name: '', logo_url: '', support_email: '', registration_enabled: false, allowed_email_domains: '',
  })

  // La vista previa se retrasa a propósito: sin esto, cada tecla mientras se
  // escribe «https://…» es un pedido de imagen al servidor y un `onError`.
  const logoPreview = useDebounced(form.logo_url.trim(), 400)

  // Se hidrata cuando llega la consulta; sin esto el formulario arranca vacío y
  // guardar borraría los valores que había.
  useEffect(() => {
    if (!ajustes.data) return
    setForm({
      panel_name: ajustes.data.panel_name || '',
      logo_url: ajustes.data.logo_url || '',
      support_email: ajustes.data.support_email || '',
      registration_enabled: Boolean(ajustes.data.registration_enabled),
      allowed_email_domains: ajustes.data.allowed_email_domains || '',
      // `??` y no `||`: un tope guardado en 0 significa SIN TOPE, y con `||` se
      // leería como ausente y el formulario lo mostraría como 1.
    })
  }, [ajustes.data])

  const guardar = useMutation({
    mutationFn: () => settingsApi.update({
      panel_name: form.panel_name.trim(),
      // Vacío va como `null` explícito, igual que el correo: es lo que le permite
      // a la barra quedarse sin ícono en vez de guardar una cadena vacía que
      // después hay que interpretar en cada lectura.
      logo_url: form.logo_url.trim() || null,
      support_email: form.support_email.trim() || null,
      registration_enabled: form.registration_enabled,
      allowed_email_domains: form.allowed_email_domains.trim() || null,
    }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.appSettings })
      // El nombre del panel se cachea con `staleTime: Infinity` para la barra y
      // el título: sin invalidar esta clave, el cambio no se ve hasta recargar.
      qc.invalidateQueries({ queryKey: PANEL_NAME_QUERY_KEY })
      setToast(t('admin.settings.saved'))
    },
    onError: (e) => setError(errorMessage(e))
  })

  const probar = useMutation({
    mutationFn: () => settingsApi.smtpTest(),
    onSuccess: (r) => setToast(`${t('admin.settings.smtp.testOk')} (${r.to})`),
    onError: (e) => setError(errorMessage(e))
  })

  const configurado = smtp.data?.configured

  return (
    <Box>
      <PageHeader title={t('admin.settings.title')} subtitle={t('admin.settings.subtitle')} />

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {/* Pestañas por CLAVE y no por índice: la primera es condicional, y con
          índices numéricos agregarla o quitarla corría todas las demás —el mismo
          `tab === 1` mostraba capacidad para el superadministrador y plantillas
          para el resto. Scrollable porque con cuatro no entran en un teléfono. */}
      <Tabs
        value={pestañaActual}
        onChange={(_, v) => setTab(v)}
        variant="scrollable"
        scrollButtons="auto"
        sx={{ mb: 2 }}
      >
        {pestañas.map((p) => <Tab key={p.key} value={p.key} label={p.label} />)}
      </Tabs>

      {/* Primero de todo, porque es lo primero que hay que decidir al instalar:
          qué es este panel. La tarjeta se esconde sola si la sesión no puede
          cambiarlo, pero el gate va también acá —una pestaña que abre en blanco
          es peor que una pestaña que no está. */}
      {pestañaActual === 'general' && (
        <Stack spacing={2} sx={{ maxWidth: 720 }}>
          <Card>
            <CardContent>
              <Stack spacing={2.5}>
                <Typography variant="subtitle1">{t('admin.settings.identity.title')}</Typography>
                <TextField
                  label={t('admin.settings.identity.panelName')} value={form.panel_name}
                  onChange={(e) => setForm({ ...form, panel_name: e.target.value })}
                />
                <TextField
                  label={t('admin.settings.identity.logoUrl')} value={form.logo_url}
                  onChange={(e) => setForm({ ...form, logo_url: e.target.value })}
                  helperText={t('admin.settings.identity.logoHint')}
                  placeholder="/isotipo.png"
                />

                {/* La vista previa va sobre el color REAL de la barra (`appBar`,
                    que en seis de los siete temas no es `primary`). Un isotipo
                    oscuro sobre fondo oscuro es justo el error que esto existe
                    para hacer visible ANTES de guardar. */}
                <Box>
                  <Typography variant="caption" color="text.secondary" display="block" sx={{ mb: 0.5 }}>
                    {t('admin.settings.identity.logoPreview')}
                  </Typography>
                  <Box sx={{ bgcolor: 'appBar.main', color: 'appBar.contrastText', px: 2, py: 1.5, borderRadius: 1 }}>
                    <PanelBrand
                      name={form.panel_name || 'LuchoVMs'}
                      logoUrl={logoPreview || null}
                      size={32}
                    />
                  </Box>
                </Box>

                <TextField
                  label={t('admin.settings.identity.supportEmail')} value={form.support_email}
                  onChange={(e) => setForm({ ...form, support_email: e.target.value })}
                  helperText={t('admin.settings.identity.supportHint')}
                />
              </Stack>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <Stack spacing={2.5}>
                <Typography variant="subtitle1">{t('admin.settings.registration.title')}</Typography>

                <FormControlLabel
                  control={
                    <Switch
                      checked={form.registration_enabled}
                      onChange={(e) => setForm({ ...form, registration_enabled: e.target.checked })}
                    />
                  }
                  label={t('admin.settings.registration.enabled')}
                />

                {/* El ESTADO EFECTIVO, que no siempre es el del interruptor.
                    Sin esto, prender el registro sin correo configurado no
                    produce ningún efecto visible: el botón no aparece en el
                    login y no hay forma de saber por qué. */}
                <Alert severity={form.registration_enabled ? (configurado ? 'success' : 'warning') : 'info'}>
                  <AlertTitle>{t('admin.settings.registration.effective')}</AlertTitle>
                  {!form.registration_enabled
                    ? t('admin.settings.registration.offByChoice')
                    : configurado
                      ? t('admin.settings.registration.on')
                      : t('admin.settings.registration.blockedByMail')}
                </Alert>

                <TextField
                  label={t('admin.settings.registration.domains')}
                  value={form.allowed_email_domains}
                  onChange={(e) => setForm({ ...form, allowed_email_domains: e.target.value })}
                  helperText={t('admin.settings.registration.domainsHint')}
                  multiline minRows={2}
                />
              </Stack>
            </CardContent>
          </Card>

            <Card>
            <CardContent>
              <Stack spacing={2}>
                <Stack direction="row" spacing={1.5} alignItems="center">
                  <MailIcon color="action" />
                  <Typography variant="subtitle1">{t('admin.settings.smtp.title')}</Typography>
                  <Chip
                    size="small"
                    color={configurado ? 'success' : 'default'}
                    label={configurado ? t('admin.settings.smtp.configured') : t('admin.settings.smtp.notConfigured')}
                  />
                </Stack>

                <Typography variant="body2" color="text.secondary">
                  {t('admin.settings.smtp.readonly')}
                </Typography>

                {/* Solo lectura: la configuración vive en el `.env`. Se muestra
                    lo que el PROCESO está viendo, que es lo único que permite
                    darse cuenta de que faltó reiniciar el servicio. */}
                <Stack spacing={0.5}>
                  <Dato label={t('admin.settings.smtp.host')} valor={smtp.data?.host} />
                  <Dato label={t('admin.settings.smtp.port')} valor={smtp.data?.port} />
                  <Dato label={t('admin.settings.smtp.user')} valor={smtp.data?.user_masked} />
                  <Dato
                    label={t('admin.settings.smtp.password')}
                    valor={smtp.data?.has_password ? t('admin.settings.smtp.passwordSet') : t('admin.settings.smtp.passwordUnset')}
                  />
                  <Dato label={t('admin.settings.smtp.from')} valor={smtp.data?.from} />
                  <Dato label={t('admin.settings.smtp.panelUrl')} valor={smtp.data?.panel_public_url} />
                </Stack>

                <Box>
                  <Button
                    startIcon={<SendIcon />} onClick={() => probar.mutate()}
                    disabled={!configurado || probar.isPending}
                  >
                    {probar.isPending ? t('common.state.sending') : t('admin.settings.smtp.test')}
                  </Button>
                  <Typography variant="caption" display="block" color="text.secondary">
                    {t('admin.settings.smtp.testHint', { email: email || '' })}
                  </Typography>
                </Box>
              </Stack>
            </CardContent>
          </Card>

          {/* Mismo diagnóstico que el SMTP, y por el mismo motivo: sin esto,
              «el registro se sigue llenando de bots» no distingue entre que
              falten las claves, que el proceso no haya releído el `.env`, o que
              el umbral esté tan bajo que no rechaza nada. */}
          <Card>
            <CardContent>
              <Stack spacing={2}>
                <Stack direction="row" spacing={1.5} alignItems="center">
                  <ShieldIcon color="action" />
                  <Typography variant="subtitle1">{t('admin.settings.captcha.title')}</Typography>
                  <Chip
                    size="small"
                    color={captcha.data?.configured ? 'success' : 'default'}
                    label={captcha.data?.configured
                      ? t('admin.settings.smtp.configured')
                      : t('admin.settings.smtp.notConfigured')}
                  />
                </Stack>

                <Typography variant="body2" color="text.secondary">
                  {captcha.data?.configured
                    ? t('admin.settings.captcha.on')
                    : t('admin.settings.captcha.off')}
                </Typography>

                {captcha.data?.configured && (
                  <Stack spacing={0.5}>
                    <Dato label={t('admin.settings.captcha.provider')} valor="reCAPTCHA v3" />
                    <Dato label={t('admin.settings.captcha.siteKey')} valor={captcha.data.site_key} />
                    <Dato label={t('admin.settings.captcha.minScore')} valor={captcha.data.min_score} />
                    <Dato
                      label={t('admin.settings.captcha.onOutage')}
                      valor={captcha.data.fail_open
                        ? t('admin.settings.captcha.failOpen')
                        : t('admin.settings.captcha.failClosed')}
                    />
                  </Stack>
                )}
              </Stack>
            </CardContent>
          </Card>

          <Box>
            <Button variant="contained" onClick={() => guardar.mutate()} disabled={guardar.isPending}>
              {guardar.isPending ? t('common.state.saving') : t('common.actions.save')}
            </Button>
          </Box>
        </Stack>
      )}

      {pestañaActual === 'plantillas' && <EditorDePlantillas onError={setError} onToast={setToast} fecha={fecha} />}

      {toast}
    </Box>
  )
}

function Dato ({ label, valor }: { label: string, valor?: string | number | null }) {
  return (
    <Stack direction="row" spacing={1}>
      <Typography variant="body2" color="text.secondary" sx={{ minWidth: 160 }}>{label}</Typography>
      <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{valor ?? '—'}</Typography>
    </Stack>
  )
}

