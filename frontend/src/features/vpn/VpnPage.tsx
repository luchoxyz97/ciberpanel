import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Button, Card, CardActionArea, CardContent, Chip, Dialog, DialogActions,
  DialogContent, DialogContentText, DialogTitle, Grid2 as Grid, Stack, TextField,
  Typography, CircularProgress
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import VpnKeyIcon from '@mui/icons-material/VpnKeyOutlined'
import { vpnApi, type VpnNetwork } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { EmptyState } from '../../shared/EmptyState'
import { SelectorDeMaquinas } from './SelectorDeMaquinas'
import { useToast } from '../../shared/useToast'

/**
 * Las redes VPN del usuario.
 *
 * Una red es un grupo cerrado con un alcance propio: sus integrantes llegan a
 * las máquinas que la red tiene elegidas, y a nada más. No se ven entre ellos ni
 * salen a internet por el túnel.
 *
 * El permiso es de la RED y no del integrante, que es lo que hace que dos redes
 * del mismo usuario signifiquen algo distinto en vez de ser dos formas de
 * agrupar a la misma gente.
 */
export function VpnPage () {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('vpn.manage.own') || hasPermission('vpn.manage.all')

  const [open, setOpen] = useState(false)
  const [nombre, setNombre] = useState('')
  const [maquinas, setMaquinas] = useState<number[]>([])
  const [error, setError] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({ queryKey: qk.vpnNetworks, queryFn: () => vpnApi.listNetworks() })

  const createMutation = useMutation({
    mutationFn: () => vpnApi.createNetwork(nombre.trim(), maquinas),
    onSuccess: (red) => {
      qc.invalidateQueries({ queryKey: qk.vpnNetworks })
      setOpen(false)
      setNombre('')
      setMaquinas([])
      setToast('Red creada')
      // Se entra directo: una red vacía no sirve de nada, lo siguiente es
      // siempre cargar el primer integrante.
      navigate(`/vpn/${red.id}`)
    },
    onError: (e) => setError(errorMessage(e))
  })

  function abrir () {
    setNombre('')
    setMaquinas([])
    setError(null)
    setOpen(true)
  }

  return (
    <Box>
      <PageHeader
        title="VPN"
        subtitle="Redes privadas para llegar a tus máquinas virtuales sin exponerlas a internet."
      >
        {canManage && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={abrir}>
            Crear red
          </Button>
        )}
      </PageHeader>

      <ErrorAlert error={query.isError ? errorMessage(query.error) : null} />

      {query.isLoading
        ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}><CircularProgress /></Box>
          )
        : query.data && query.data.length > 0
          ? (
            <Grid container spacing={2}>
              {query.data.map((red) => <TarjetaRed key={red.id} red={red} />)}
            </Grid>
            )
          : (
            <EmptyState
              icon={<VpnKeyIcon />}
              title={t('vpn.empty')}
              action={canManage && (
                <Button variant="contained" startIcon={<AddIcon />} onClick={abrir}>
                  Crear la primera red
                </Button>
              )}
            >
              Una red VPN te deja dar acceso a tus máquinas virtuales a quien vos decidas,
              sin abrir un solo puerto a internet. Cargás el nombre de cada integrante y el
              panel le genera su configuración para descargar o escanear.
            </EmptyState>
            )}

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('vpn.create')}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            El panel le asigna un rango de direcciones propio. Después vas a poder ir cargando
            los integrantes uno por uno.
          </DialogContentText>
          <ErrorAlert error={error} onClose={() => setError(null)} />
          <TextField
            autoFocus
            fullWidth
            label={t('vpn.networkName')}
            placeholder={t('vpn.networkNamePlaceholder')}
            value={nombre}
            onChange={(e) => setNombre(e.target.value)}
            inputProps={{ maxLength: 64 }}
            sx={{ mb: 3 }}
          />
          <Typography variant="subtitle2" sx={{ mb: 1 }}>¿A qué máquinas llega?</Typography>
          <SelectorDeMaquinas seleccionadas={maquinas} onChange={setMaquinas} />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>{t('common.actions.cancel')}</Button>
          <Button
            variant="contained"
            disabled={!nombre.trim() || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            Crear
          </Button>
        </DialogActions>
      </Dialog>

      {toast}
    </Box>
  )
}

function TarjetaRed ({ red }: { red: VpnNetwork }) {
  const t = useT()
  const navigate = useNavigate()
  const total = red.peer_count ?? 0
  const capacidad = red.capacity ?? 0
  const maquinas = red.vm_count ?? 0

  return (
    <Grid size={{ xs: 12, sm: 6, md: 4 }}>
      <Card variant="outlined" sx={{ height: '100%' }}>
        <CardActionArea onClick={() => navigate(`/vpn/${red.id}`)} sx={{ height: '100%' }}>
          <CardContent>
            <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={1}>
              <Typography variant="h6" noWrap sx={{ minWidth: 0 }}>{red.name}</Typography>
              {/* La suspensión del sistema y el apagado voluntario del dueño
                  son cosas distintas: si se vieran igual, el usuario intentaría
                  "habilitar" una red que el sistema volvería a bajar. */}
              {red.admin_suspended
                ? <Chip size="small" label={t('vpn.suspended.chip')} color="error" />
                : !red.enabled && <Chip size="small" label={t('vpn.disabled')} color="warning" />}
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              {red.subnet_cidr}
            </Typography>
            <Typography variant="body2" sx={{ mt: 2 }}>
              {total === 0
                ? 'Sin integrantes'
                : `${total} integrante${total === 1 ? '' : 's'}${capacidad ? ` de ${capacidad}` : ''}`}
            </Typography>
            <Typography variant="body2" color={maquinas === 0 ? 'warning.main' : 'text.secondary'}>
              {maquinas === 0
                ? 'No llega a ninguna máquina'
                : `Llega a ${maquinas} máquina${maquinas === 1 ? '' : 's'}`}
            </Typography>
          </CardContent>
        </CardActionArea>
      </Card>
    </Grid>
  )
}
