import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogContentText, DialogTitle, IconButton, Stack, Switch, Table,
  TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import ArrowBackIcon from '@mui/icons-material/ArrowBackOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import EditIcon from '@mui/icons-material/EditOutlined'
import QrCodeIcon from '@mui/icons-material/QrCode2'
import { vpnApi, type VpnPeer, type VpnPeerCredentials } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { useToast } from '../../shared/useToast'
import { useWindowFocused } from '../../shared/useWindowFocused'
import { CredencialesDialog } from './CredencialesDialog'
import { bytes, desdeHandshake } from './desdeHandshake'

/** Cada cuánto se refresca el estado de conexión mientras se mira la pantalla. */
const REFRESCO_MS = 15_000

export function VpnNetworkPage () {
  const { id } = useParams()
  const networkId = Number(id)
  const qc = useQueryClient()
  const navigate = useNavigate()
  const enfocado = useWindowFocused()

  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('vpn.manage.own') || hasPermission('vpn.manage.all')

  const [agregando, setAgregando] = useState(false)
  const [etiqueta, setEtiqueta] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [verCredenciales, setVerCredenciales] = useState<{ peer: VpnPeer, cred?: VpnPeerCredentials } | null>(null)
  const [renombrando, setRenombrando] = useState<VpnPeer | null>(null)
  const [nuevoNombre, setNuevoNombre] = useState('')
  const [aBorrar, setABorrar] = useState<VpnPeer | null>(null)
  const [borrarRed, setBorrarRed] = useState(false)
  const { setToast, toast } = useToast()

  const redQuery = useQuery({
    queryKey: qk.vpnNetwork(networkId),
    queryFn: () => vpnApi.getNetwork(networkId)
  })

  const peersQuery = useQuery({
    queryKey: qk.vpnPeers(networkId),
    queryFn: () => vpnApi.listPeers(networkId),
    // Se pausa cuando la pestaña no tiene foco: el estado de conexión solo
    // importa cuando alguien lo está mirando, y sin esto una pestaña olvidada
    // consulta para siempre.
    refetchInterval: enfocado ? REFRESCO_MS : false
  })

  const red = redQuery.data
  const peers = peersQuery.data?.data ?? []
  const meta = peersQuery.data?.meta as { interface_up?: boolean, capacity?: number } | undefined
  const lleno = Boolean(meta?.capacity && peers.length >= meta.capacity)

  const invalidar = () => {
    qc.invalidateQueries({ queryKey: qk.vpnPeers(networkId) })
    qc.invalidateQueries({ queryKey: qk.vpnNetworks })
  }
  const onError = (e: unknown) => setError(errorMessage(e))

  const addMutation = useMutation({
    mutationFn: () => vpnApi.createPeer(networkId, etiqueta.trim()),
    onSuccess: (creado) => {
      invalidar()
      setAgregando(false)
      setEtiqueta('')
      // Se abre directo el QR: el alta no sirve de nada hasta que la
      // configuración llegue al dispositivo, y las credenciales ya vinieron en
      // esta misma respuesta.
      setVerCredenciales({ peer: creado, cred: creado })
    },
    onError
  })

  const toggleMutation = useMutation({
    mutationFn: ({ peer, enabled }: { peer: VpnPeer, enabled: boolean }) =>
      vpnApi.updatePeer(peer.id, { enabled }),
    onSuccess: (_d, v) => { invalidar(); setToast(v.enabled ? 'Integrante habilitado' : 'Acceso cortado') },
    onError
  })

  const renameMutation = useMutation({
    mutationFn: () => vpnApi.updatePeer(renombrando!.id, { label: nuevoNombre.trim() }),
    onSuccess: () => { invalidar(); setRenombrando(null); setToast('Nombre actualizado') },
    onError
  })

  const deleteMutation = useMutation({
    mutationFn: () => vpnApi.removePeer(aBorrar!.id),
    onSuccess: () => { invalidar(); setABorrar(null); setToast('Integrante eliminado') },
    onError
  })

  const deleteNetworkMutation = useMutation({
    mutationFn: () => vpnApi.removeNetwork(networkId),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.vpnNetworks })
      navigate('/vpn')
    },
    onError
  })

  const toggleRedMutation = useMutation({
    mutationFn: (enabled: boolean) => vpnApi.updateNetwork(networkId, { enabled }),
    onSuccess: (_d, enabled) => {
      qc.invalidateQueries({ queryKey: qk.vpnNetwork(networkId) })
      invalidar()
      setToast(enabled ? 'Red habilitada' : 'Red deshabilitada: se cortaron los túneles')
    },
    onError
  })

  if (redQuery.isLoading) {
    return <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}><CircularProgress /></Box>
  }
  if (redQuery.isError || !red) {
    return <ErrorAlert error={errorMessage(redQuery.error)} />
  }

  return (
    <Box>
      <Button startIcon={<ArrowBackIcon />} onClick={() => navigate('/vpn')} sx={{ mb: 1 }}>
        Volver a las redes
      </Button>

      <PageHeader
        title={red.name}
        subtitle={`Rango ${red.subnet_cidr} · interfaz ${red.interface}`}
      >
        {canManage && (
          <Stack direction="row" spacing={1}>
            <Button color="error" startIcon={<DeleteIcon />} onClick={() => setBorrarRed(true)}>
              Eliminar red
            </Button>
            <Button
              variant="contained"
              startIcon={<AddIcon />}
              disabled={lleno}
              onClick={() => { setEtiqueta(''); setError(null); setAgregando(true) }}
            >
              Agregar integrante
            </Button>
          </Stack>
        )}
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {meta?.interface_up === false && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          La interfaz <b>{red.interface}</b> no está levantada en el servidor. Podés administrar la
          red igual, pero nadie va a poder conectarse hasta que se habilite.
        </Alert>
      )}

      {!red.enabled && (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={canManage && (
            <Button size="small" onClick={() => toggleRedMutation.mutate(true)}>Habilitar</Button>
          )}
        >
          Esta red está deshabilitada: ninguno de sus integrantes puede conectarse.
        </Alert>
      )}

      {lleno && (
        <Alert severity="info" sx={{ mb: 2 }}>
          La red llegó a su tope de {meta?.capacity} integrantes. Para sumar más, creá otra red.
        </Alert>
      )}

      <Card variant="outlined">
        <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
          {peers.length === 0
            ? (
              <Box sx={{ textAlign: 'center', py: 6, px: 2 }}>
                <Typography variant="h6" gutterBottom>Todavía no hay integrantes</Typography>
                <Typography variant="body2" color="text.secondary">
                  Cargá el nombre de una persona o de un dispositivo y el panel genera sus claves,
                  le asigna una dirección y arma la configuración para descargar o escanear.
                </Typography>
              </Box>
              )
            : (
              <Box sx={{ overflowX: 'auto' }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>Integrante</TableCell>
                      <TableCell>Dirección</TableCell>
                      <TableCell>Estado</TableCell>
                      <TableCell>Tráfico</TableCell>
                      <TableCell align="right">Acciones</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {peers.map((peer) => {
                      const estado = desdeHandshake(peer.last_handshake)
                      return (
                        <TableRow key={peer.id} hover>
                          <TableCell>
                            <Typography variant="body2" sx={{ fontWeight: 500 }}>{peer.label}</Typography>
                            {peer.endpoint && (
                              <Typography variant="caption" color="text.secondary">desde {peer.endpoint}</Typography>
                            )}
                          </TableCell>
                          <TableCell sx={{ fontFamily: 'monospace' }}>{peer.address}</TableCell>
                          <TableCell>
                            {!peer.enabled
                              ? <Chip size="small" label="Deshabilitado" />
                              : (
                                <Chip
                                  size="small"
                                  label={estado.texto}
                                  color={estado.conectado ? 'success' : estado.nunca ? 'default' : 'warning'}
                                  variant={estado.conectado ? 'filled' : 'outlined'}
                                />
                                )}
                          </TableCell>
                          <TableCell>
                            <Typography variant="caption" color="text.secondary">
                              ↓ {bytes(peer.rx_bytes)} · ↑ {bytes(peer.tx_bytes)}
                            </Typography>
                          </TableCell>
                          <TableCell align="right">
                            <Stack direction="row" spacing={0.5} justifyContent="flex-end" alignItems="center">
                              <Tooltip title="Ver configuración y QR">
                                <IconButton size="small" onClick={() => setVerCredenciales({ peer })}>
                                  <QrCodeIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                              {canManage && (
                                <>
                                  <Tooltip title="Cambiar el nombre">
                                    <IconButton
                                      size="small"
                                      onClick={() => { setRenombrando(peer); setNuevoNombre(peer.label) }}
                                    >
                                      <EditIcon fontSize="small" />
                                    </IconButton>
                                  </Tooltip>
                                  <Tooltip title={peer.enabled ? 'Cortar el acceso' : 'Volver a habilitar'}>
                                    <Switch
                                      size="small"
                                      checked={peer.enabled}
                                      onChange={(e) => toggleMutation.mutate({ peer, enabled: e.target.checked })}
                                    />
                                  </Tooltip>
                                  <Tooltip title="Eliminar">
                                    <IconButton size="small" color="error" onClick={() => setABorrar(peer)}>
                                      <DeleteIcon fontSize="small" />
                                    </IconButton>
                                  </Tooltip>
                                </>
                              )}
                            </Stack>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </Box>
              )}
        </CardContent>
      </Card>

      {/* --- Alta ------------------------------------------------------- */}
      <Dialog open={agregando} onClose={() => setAgregando(false)} fullWidth maxWidth="sm">
        <DialogTitle>Agregar integrante</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            Poné un nombre que te sirva para reconocerlo: una persona o un dispositivo.
            El panel genera las claves y la dirección solo.
          </DialogContentText>
          <ErrorAlert error={error} onClose={() => setError(null)} />
          <TextField
            autoFocus
            fullWidth
            label="Nombre del integrante"
            placeholder="Notebook de Juan"
            value={etiqueta}
            onChange={(e) => setEtiqueta(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && etiqueta.trim()) addMutation.mutate() }}
            inputProps={{ maxLength: 128 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAgregando(false)}>Cancelar</Button>
          <Button
            variant="contained"
            disabled={!etiqueta.trim() || addMutation.isPending}
            onClick={() => addMutation.mutate()}
          >
            Agregar
          </Button>
        </DialogActions>
      </Dialog>

      {/* --- Renombrar --------------------------------------------------- */}
      <Dialog open={Boolean(renombrando)} onClose={() => setRenombrando(null)} fullWidth maxWidth="xs">
        <DialogTitle>Cambiar el nombre</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus fullWidth sx={{ mt: 1 }}
            label="Nombre del integrante"
            value={nuevoNombre}
            onChange={(e) => setNuevoNombre(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && nuevoNombre.trim()) renameMutation.mutate() }}
            inputProps={{ maxLength: 128 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenombrando(null)}>Cancelar</Button>
          <Button
            variant="contained"
            disabled={!nuevoNombre.trim() || renameMutation.isPending}
            onClick={() => renameMutation.mutate()}
          >
            Guardar
          </Button>
        </DialogActions>
      </Dialog>

      {/* --- Credenciales ------------------------------------------------ */}
      {verCredenciales && (
        <CredencialesDialog
          peer={verCredenciales.peer}
          precargadas={verCredenciales.cred}
          onClose={() => setVerCredenciales(null)}
        />
      )}

      {/* --- Bajas ------------------------------------------------------- */}
      <ConfirmDialog
        open={Boolean(aBorrar)}
        title="Eliminar integrante"
        message={<>
          <b>{aBorrar?.label}</b> pierde el acceso de inmediato y su configuración deja de servir.
          Si más adelante lo volvés a agregar, va a recibir claves y dirección nuevas.
        </>}
        confirmLabel="Eliminar"
        loading={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setABorrar(null)}
      />

      <ConfirmDialog
        open={borrarRed}
        title="Eliminar la red"
        message={<>
          Se eliminan la red <b>{red.name}</b> y sus {peers.length} integrante(s). Todos pierden
          el acceso y sus configuraciones dejan de servir. No se puede deshacer.
        </>}
        confirmText={red.name}
        confirmLabel="Eliminar la red"
        loading={deleteNetworkMutation.isPending}
        onConfirm={() => deleteNetworkMutation.mutate()}
        onClose={() => setBorrarRed(false)}
      />

      {toast}
    </Box>
  )
}
