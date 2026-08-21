import { useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import {
  Grid2 as Grid, Card, CardContent, CardActionArea, Typography, Box,
  Stack, Divider, Button
} from '@mui/material'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import ArrowForwardIcon from '@mui/icons-material/ArrowForward'
import CheckCircleIcon from '@mui/icons-material/CheckCircle'
import { useAuthStore } from '../../auth/store'
import { vmsApi, MAX_PAGE_LIMIT } from '../../api/endpoints'
import { qk } from '../../shared/queryKeys'
import { readRecentVms, writeRecentVms, describeAge } from './recentVms'
import { VmStateIcon } from './VmStateIcon'
import { gb } from '../../shared/format'
import { useT } from '../../i18n/t'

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
  const user = useAuthStore((s) => s.user)

  // El mismo `BillingSummary` que muestra el saldo de la barra superior, bajo la
  // misma clave: antes esta pantalla lo pedía por `/users/:id/usage` y el badge
  // por `/billing/me`, dos entradas de caché con los mismos números y la
  // posibilidad de mostrarlos distintos.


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



  const vmRows = vms.data?.data || []
  const running = vmRows.filter((v) => (v.live_state || v.last_known_state) === 'running').length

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
          <PanelCard title={t('dashboard.resources')}>
            {/* Se calcula de las máquinas que esta misma pantalla ya trajo, y no
                de un endpoint de consumo. Aquel existía para el panel de
                hosting, donde el consumo era lo que se facturaba; acá lo que se
                cobra es el tiempo de sesión, así que el hierro es información
                de capacidad y no de cuenta corriente. Sumarlo local es una línea
                y ahorra un pedido. */}
            <Grid container spacing={2}>
              <Stat value={vmRows.length} label={t('dashboard.machines')} />
              <Stat value={vmRows.reduce((a, v) => a + (v.vcpus || 0), 0)} label={t('dashboard.vcpus')} />
              <Stat value={gb(vmRows.reduce((a, v) => a + (v.memory_mb || 0), 0))} label={t('dashboard.ramGb')} />
              <Stat value={vmRows.reduce((a, v) => a + (v.disk_gb || 0), 0)} label={t('dashboard.diskGb')} />
            </Grid>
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

      </Grid>
    </Box>
  )
}
