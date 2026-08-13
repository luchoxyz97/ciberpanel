import { useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Grid2 as Grid, Card, CardContent, CardActionArea, Typography, LinearProgress, Box,
  Stack, Divider, Button, Chip, Alert, AlertTitle
} from '@mui/material'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import ArrowForwardIcon from '@mui/icons-material/ArrowForward'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import ScheduleIcon from '@mui/icons-material/ScheduleOutlined'
import { useAuthStore } from '../../auth/store'
import { billingApi, vmsApi, ipPoolApi, MAX_PAGE_LIMIT } from '../../api/endpoints'
import { qk } from '../../shared/queryKeys'
import { useOperationMode } from '../../shared/useOperationMode'
import { readRecentVms, writeRecentVms, describeAge } from './recentVms'
import { VmStateIcon } from './VmStateIcon'
import { formatBalance } from '../billing/formatBalance'
import { describeRunway } from '../billing/runway'
import { gb } from '../../shared/format'
import { envolverMoneda, useFormato } from '../../i18n/format'
import { useUnidadDePrecio } from '../../shared/useUnidadDePrecio'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

/** Barra de uso. Sin `max` no hay tope que mostrar: solo la cifra. */
function UsageBar ({ label, used, max }: { label: string, used: number, max: number | null }) {
  const pct = max ? Math.min(100, (used / max) * 100) : 0
  return (
    <Box sx={{ mb: 2 }}>
      <Stack direction="row" justifyContent="space-between" sx={{ mb: 0.5 }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="body2" color="text.secondary">{used} / {max ?? '∞'}</Typography>
      </Stack>
      <LinearProgress variant="determinate" value={max ? pct : 0} sx={{ height: 6, borderRadius: 3 }} />
    </Box>
  )
}

/** Cifra grande con su rótulo debajo, como los contadores de la consola. */
function Stat ({ value, label }: { value: number, label: string }) {
  return (
    <Grid size={6}>
      <Typography variant="h5" sx={{ lineHeight: 1.2 }}>{value}</Typography>
      <Typography variant="caption" color="text.secondary">{label}</Typography>
    </Grid>
  )
}


/** Encabezado de tarjeta al estilo de la consola: icono, título y una acción al pie. */
function PanelCard ({ title, children, action }: {
  title: string
  children: React.ReactNode
  action?: { label: string, onClick: () => void }
}) {
  return (
    <Card sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <CardContent sx={{ flexGrow: 1 }}>
        <Typography variant="subtitle1" fontWeight={500} sx={{ mb: 2 }}>{title}</Typography>
        {children}
      </CardContent>
      {action && (
        <>
          <Divider />
          <Box sx={{ p: 1 }}>
            <Button size="small" startIcon={<ArrowForwardIcon fontSize="small" />} onClick={action.onClick}>
              {action.label}
            </Button>
          </Box>
        </>
      )}
    </Card>
  )
}

export function DashboardPage () {
  const t = useT()
  const navigate = useNavigate()
  const { credito } = useFormato()
  const { etiqueta, precio, equivalencia } = useUnidadDePrecio()
  const user = useAuthStore((s) => s.user)
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canIps = hasPermission('ippool.read')
  const puedeElegirModo = hasPermission('network.mode.manage')
  const { configurado: modoConfigurado } = useOperationMode()

  // El mismo `BillingSummary` que muestra el saldo de la barra superior, bajo la
  // misma clave: antes esta pantalla lo pedía por `/users/:id/usage` y el badge
  // por `/billing/me`, dos entradas de caché con los mismos números y la
  // posibilidad de mostrarlos distintos.
  const usage = useQuery({
    queryKey: qk.billingMe,
    queryFn: billingApi.me,
    enabled: Boolean(user)
  })

  const vms = useQuery({
    queryKey: qk.vms,
    queryFn: () => vmsApi.list({ limit: MAX_PAGE_LIMIT })
  })

  // El acceso rápido, cruzado contra las VMs que existen de verdad. Borrar una
  // VM ya la saca de la lista, pero eso solo alcanza para lo que se borró en
  // ESTE navegador: queda afuera lo que se borró en otra pestaña, en otro
  // equipo, o la VM que cambió de dueño.
  const recent = useMemo(() => {
    const stored = readRecentVms()
    const rows = vms.data?.data
    const total = Number(vms.data?.meta?.total)
    // Solo se poda con el listado COMPLETO en la mano: el pedido está paginado
    // en 100, y con más VMs que eso las que no vinieron en esta página
    // parecerían borradas.
    if (!rows || !Number.isFinite(total) || total > rows.length) return stored
    const alive = new Set(rows.map((v) => v.id))
    return stored.filter((r) => alive.has(r.id))
  }, [vms.data])

  // Persistir la poda: sin esto la entrada muerta revive en la próxima visita.
  useEffect(() => { writeRecentVms(recent) }, [recent])

  const ips = useQuery({
    queryKey: qk.ipPool(),
    queryFn: () => ipPoolApi.list(),
    enabled: canIps
  })

  const ipStats = useMemo(() => {
    const rows = ips.data?.data || []
    return {
      total: rows.length,
      free: rows.filter((r) => r.status === 'free').length,
      assigned: rows.filter((r) => r.status === 'assigned').length,
      reserved: rows.filter((r) => r.status === 'reserved').length
    }
  }, [ips.data])

  const vmRows = vms.data?.data || []
  const running = vmRows.filter((v) => (v.live_state || v.last_known_state) === 'running').length

  // Menos de dos días de autonomía: el usuario todavía tiene margen para
  // reaccionar, pero ya conviene avisarle. Sin consumo (`null`) no hay nada que
  // advertir por más bajo que esté el saldo.
  const runway = usage.data?.runway_hours
  const lowBalance = runway !== null && runway !== undefined && runway < 48
  const balanceView = formatBalance(usage.data?.balance ?? 0)

  return (
    <Box>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        justifyContent="space-between"
        alignItems={{ sm: 'center' }}
        spacing={2}
        sx={{ mb: 3 }}
      >
        <Box>
          <Typography variant="h5">{t('dashboard.greeting', { name: user?.full_name?.split(' ')[0] || user?.email || '' })}</Typography>
          <Typography variant="body2" color="text.secondary">
            {t('dashboard.vmCount', { count: vmRows.length })} · {t('dashboard.runningCount', { count: running })}
          </Typography>
        </Box>
        <Card sx={{ px: 2, py: 1 }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <CheckCircleIcon sx={{ color: 'success.main' }} fontSize="small" />
            <Typography variant="body2">{t('dashboard.allOperational')}</Typography>
          </Stack>
        </Card>
      </Stack>

      {/* Lo más parecido a un «setup» que tiene el panel.
          El modo de operación arranca en «proveedor» porque es lo que era el
          panel antes de que el modo existiera, y ese default es correcto —pero
          es un default, no una decisión. Quien instala esto en su casa lo deja
          así sin enterarse de que había otra opción, y se pasa la tarde
          preguntándose por qué le pide una IP pública que no tiene.
          `configurado` es falso mientras nadie haya guardado el modo NI UNA
          vez; se apaga aunque se guarde «Proveedor», porque lo que hacía falta
          era la decisión, no un valor en particular. */}
      {puedeElegirModo && !modoConfigurado && (
        <Alert
          severity="info"
          sx={{ mb: 3 }}
          action={<Button size="small" onClick={() => navigate('/admin/settings')}>{t('dashboard.setupMode.action')}</Button>}
        >
          <AlertTitle>{t('dashboard.setupMode.title')}</AlertTitle>
          {t('dashboard.setupMode.body')}
        </Alert>
      )}

      {recent.length > 0 && (
        <Box sx={{ mb: 3 }}>
          <Typography variant="subtitle1" fontWeight={500} sx={{ mb: 1.5 }}>{t('dashboard.quickAccess')}</Typography>
          <Grid container spacing={2}>
            {recent.map((r) => (
              <Grid size={{ xs: 12, sm: 6, md: 3 }} key={r.id}>
                <Card>
                  <CardActionArea onClick={() => navigate(`/vms/${r.id}`)} sx={{ p: 2 }}>
                    <Stack direction="row" spacing={1.5} alignItems="center">
                      <DnsIcon fontSize="small" color="action" />
                      <Box sx={{ minWidth: 0 }}>
                        <Typography variant="body2" fontWeight={500} noWrap>{r.name}</Typography>
                        <Typography variant="caption" color="text.secondary">{t('dashboard.visited', { when: describeAge(r.at) })}</Typography>
                      </Box>
                    </Stack>
                  </CardActionArea>
                </Card>
              </Grid>
            ))}
          </Grid>
        </Box>
      )}

      <Grid container spacing={2}>
        <Grid size={{ xs: 12, md: 6, lg: 4 }}>
          <PanelCard title={t('dashboard.credits')}>
            {usage.data ? (
              <>
                {/* Un saldo negativo se muestra como 0.00 con la deuda al lado:
                    ver `formatBalance`. El número real se sigue usando para
                    todo el cálculo, y las vistas de administración lo muestran
                    con su signo. */}
                {/* El orden lo decide `currency_position`: «créditos» va detrás
                    del número y «$» delante, y de cuál es no hay forma de darse
                    cuenta mirando el texto. */}
                <Typography variant="h4" sx={{ fontWeight: 400, mb: 0.5 }}>
                  {usage.data.currency_position === 'prefix' && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ mr: 1 }}>
                      {usage.data.currency}
                    </Typography>
                  )}
                  {credito(balanceView.display)}
                  {usage.data.currency_position !== 'prefix' && (
                    <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                      {usage.data.currency}
                    </Typography>
                  )}
                </Typography>

                {/* La autonomía primero y en grande: es la cifra que decide si
                    hay que hacer algo hoy o no. */}
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 2 }}>
                  <ScheduleIcon fontSize="small" color={lowBalance ? 'error' : 'action'} />
                  <Typography variant="body2" color={lowBalance ? 'error.main' : 'text.secondary'}>
                    {t('dashboard.runway', { runway: describeRunway(usage.data.runway_hours) })}
                  </Typography>
                </Stack>

                {balanceView.debt !== null && (
                  <Alert severity="error" sx={{ mb: 2 }}>
                    <Trans k="dashboard.debt" c={{ b: <b /> }}
                      v={{ amount: envolverMoneda(credito(balanceView.debt), usage.data.currency, usage.data.currency_position) }} />
                  </Alert>
                )}

                {lowBalance && balanceView.debt === null && (
                  <Alert severity="warning" sx={{ mb: 2 }}>
                    {t('dashboard.lowBalance')}
                  </Alert>
                )}

                {/* El consumo en la unidad de venta del panel, con la
                    equivalencia debajo. Antes eran dos filas fijas -«Por día» y
                    «Por mes»- y la segunda decía «(30 días)» mientras el número
                    salía de un mes de 730 h: el rótulo contradecía a la cifra. */}
                <Divider sx={{ mb: 1.5 }} />
                <Stack direction="row" justifyContent="space-between">
                  <Typography variant="body2" color="text.secondary">{t('dashboard.burn', { unit: etiqueta })}</Typography>
                  <Typography variant="body2">{precio(usage.data.hourly_burn)}</Typography>
                </Stack>
                <Typography variant="caption" color="text.secondary" display="block" align="right">
                  {equivalencia(usage.data.hourly_burn)}
                </Typography>
              </>
            ) : (
              <Typography variant="body2" color="text.secondary">{t('common.state.loading')}</Typography>
            )}
          </PanelCard>
        </Grid>

        <Grid size={{ xs: 12, md: 6, lg: 4 }}>
          <PanelCard title={t('dashboard.resources')}>
            {usage.data ? (
              <>
                {/* Cifras sueltas, no barras: sin cuotas no hay techo contra el
                    cual medir, y una barra vacía con un ∞ al lado solo ocupa
                    lugar. Lo que importa acá es el total, no una proporción. */}
                <Grid container spacing={2}>
                  <Stat value={usage.data.usage.vms} label={t('dashboard.machines')} />
                  <Stat value={usage.data.usage.vcpus} label={t('dashboard.vcpus')} />
                  <Stat value={gb(usage.data.usage.memory_mb)} label={t('dashboard.ramGb')} />
                  <Stat value={usage.data.usage.disk_gb} label={t('dashboard.diskGb')} />
                </Grid>
                <Typography variant="caption" color="text.secondary" sx={{ mt: 2, display: 'block' }}>
                  {t('dashboard.noQuotas')}
                </Typography>
              </>
            ) : (
              <Typography variant="body2" color="text.secondary">{t('common.state.loading')}</Typography>
            )}
          </PanelCard>
        </Grid>

        <Grid size={{ xs: 12, md: 6, lg: 4 }}>
          <PanelCard title={t('dashboard.yourVms')} action={{ label: t('dashboard.viewAll'), onClick: () => navigate('/vms') }}>
            <Stack spacing={1.5}>
              {vmRows.slice(0, 6).map((vm) => (
                <Stack key={vm.id} direction="row" spacing={1.5} alignItems="center">
                  <VmStateIcon vm={vm} />
                  <Typography
                    variant="body2"
                    sx={{ flexGrow: 1, cursor: 'pointer', '&:hover': { textDecoration: 'underline' } }}
                    onClick={() => navigate(`/vms/${vm.id}`)}
                  >
                    {vm.name}
                  </Typography>
                  <Typography variant="caption" color="text.secondary">
                    {vm.network?.effective_ip || '—'}
                  </Typography>
                </Stack>
              ))}
              {vms.data && vmRows.length === 0 && (
                <Typography variant="body2" color="text.secondary">{t('dashboard.noVms')}</Typography>
              )}
            </Stack>
          </PanelCard>
        </Grid>

        {canIps && (
          <Grid size={{ xs: 12, md: 6, lg: 4 }}>
            <PanelCard title={t('dashboard.ipPool')} action={{ label: t('common.manage'), onClick: () => navigate('/admin/ip-pool') }}>
              {ips.data ? (
                <>
                  <Stack direction="row" spacing={1} sx={{ mb: 2 }} flexWrap="wrap" useFlexGap>
                    <Chip size="small" label={`${ipStats.free} libres`} color="success" variant="outlined" />
                    <Chip size="small" label={`${ipStats.assigned} asignadas`} color="primary" variant="outlined" />
                    <Chip size="small" label={`${ipStats.reserved} reservadas`} variant="outlined" />
                  </Stack>
                  <UsageBar label={t('dashboard.occupancy')} used={ipStats.assigned + ipStats.reserved} max={ipStats.total || null} />
                </>
              ) : (
                <Typography variant="body2" color="text.secondary">{t('common.state.loading')}</Typography>
              )}
            </PanelCard>
          </Grid>
        )}
      </Grid>
    </Box>
  )
}
