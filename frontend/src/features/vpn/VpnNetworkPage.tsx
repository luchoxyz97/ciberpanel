import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, AlertTitle, Box, Button, Card, CardContent, Chip, CircularProgress, Dialog, DialogActions,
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
import { useT } from '../../i18n/t'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { useToast } from '../../shared/useToast'
import { useWindowFocused } from '../../shared/useWindowFocused'
import { CredencialesDialog } from './CredencialesDialog'
import { SelectorDeMaquinas } from './SelectorDeMaquinas'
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
  const [editandoAlcance, setEditandoAlcance] = useState(false)
  const [maquinas, setMaquinas] = useState<number[]>([])
  const t = useT()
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
  const meta = peersQuery.data?.meta as
    { interface_up?: boolean, fwmark_ok?: boolean, capacity?: number } | undefined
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

  const alcanceMutation = useMutation({
    mutationFn: () => vpnApi.updateNetwork(networkId, { vm_ids: maquinas }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: qk.vpnNetwork(networkId) })
      qc.invalidateQueries({ queryKey: qk.vpnNetworks })
      setEditandoAlcance(false)
      setToast('Alcance actualizado: los integrantes tienen que volver a bajar su configuración')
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
              {t('vpn.addPeer')}
            </Button>
          </Stack>
        )}
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {/* La suspensión del SERVICIO va primero: cuando está, todo lo demás es
          ruido — la interfaz puede estar perfecta y la red no conectar igual.
          Y hay DOS motivos que se arreglan en lugares distintos, así que el
          cartel dice cuál es en vez de un genérico. */}
      {red.admin_suspended && (
        <Alert severity="error" sx={{ mb: 2 }}>
          <AlertTitle>{t('vpn.suspended.title')}</AlertTitle>
          {red.suspend_reason === 'Sin créditos'
            ? t('vpn.suspended.noCredits')
            : red.suspend_reason === 'Sin máquinas privadas activas'
              ? t('vpn.suspended.noPrivateVm')
              : t('vpn.suspended.generic', { reason: red.suspend_reason || '' })}
        </Alert>
      )}

      {meta?.interface_up === false && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          La interfaz <b>{red.interface}</b> no está levantada en el servidor. Podés administrar la
          red igual, pero nadie va a poder conectarse hasta que se habilite.
        </Alert>
      )}

      {meta?.interface_up !== false && meta?.fwmark_ok === false && (
        <Alert severity="error" sx={{ mb: 2 }}>
          A la interfaz <b>{red.interface}</b> le falta su <code>FwMark</code> en el servidor.
          Ningún integrante va a poder conectarse: el handshake llega, pero el servidor contesta
          desde la dirección equivocada y el cliente descarta la respuesta —se queda en «0 B
          recibido». No es un problema de esta red ni de la configuración del integrante. Está
          documentado en el README, sección <b>FwMark</b>.
        </Alert>
      )}

      {!red.enabled && (
        <Alert
          severity="warning"
          sx={{ mb: 2 }}
          action={canManage && (
            <Button size="small" onClick={() => toggleRedMutation.mutate(true)}>{t('vpn.enable')}</Button>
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

      <Card variant="outlined" sx={{ mb: 2 }}>
        <CardContent>
          <Stack direction="row" justifyContent="space-between" alignItems="center" spacing={2} sx={{ mb: 1 }}>
            <Typography variant="subtitle1">{t('vpn.reaches')}</Typography>
            {canManage && (
              <Button
                size="small"
                startIcon={<EditIcon />}
                onClick={() => { setMaquinas((red.vms ?? []).map((v) => v.id)); setEditandoAlcance(true) }}
              >
                Cambiar
              </Button>
            )}
          </Stack>
          {(red.vms ?? []).length === 0
            ? (
              <Typography variant="body2" color="warning.main">
                Ninguna. Los integrantes se pueden conectar, pero no van a llegar a nada hasta que
                elijas al menos una máquina.
              </Typography>
              )
            : (
              <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
                {(red.vms ?? []).map((vm) => (
                  <Chip
                    key={vm.id}
                    label={`${vm.name} · ${vm.private_ip || vm.ip_address || 'sin IP'}`}
                    size="small"
                    variant="outlined"
                    onClick={() => navigate(`/vms/${vm.id}`)}
                  />
                ))}
              </Stack>
              )}
        </CardContent>
      </Card>

      <Card variant="outlined">
        <CardContent sx={{ p: 0, '&:last-child': { pb: 0 } }}>
          {peers.length === 0
            ? (
              <Box sx={{ textAlign: 'center', py: 6, px: 2 }}>
                <Typography variant="h6" gutterBottom>{t('vpn.noPeers')}</Typography>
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
                      <TableCell>{t('vpn.peer')}</TableCell>
                      <TableCell>{t('vpn.address')}</TableCell>
                      <TableCell>{t('vpn.status')}</TableCell>
                      <TableCell>{t('vpn.traffic')}</TableCell>
                      <TableCell align="right">{t('vpn.actions')}</TableCell>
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
                              ? <Chip size="small" label={t('vpn.peerDisabled')} />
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
                              <Tooltip title={t('vpn.viewConfig')}>
                                <IconButton size="small" onClick={() => setVerCredenciales({ peer })}>
                                  <QrCodeIcon fontSize="small" />
                                </IconButton>
                              </Tooltip>
                              {canManage && (
                                <>
                                  <Tooltip title={t('vpn.rename')}>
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
                                  <Tooltip title={t('common.actions.delete')}>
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
        <DialogTitle>{t('vpn.addPeer')}</DialogTitle>
        <DialogContent>
          <DialogContentText sx={{ mb: 2 }}>
            Poné un nombre que te sirva para reconocerlo: una persona o un dispositivo.
            El panel genera las claves y la dirección solo.
          </DialogContentText>
          <ErrorAlert error={error} onClose={() => setError(null)} />
          <TextField
            autoFocus
            fullWidth
            label={t('vpn.peerName')}
            placeholder={t('vpn.peerNamePlaceholder')}
            value={etiqueta}
            onChange={(e) => setEtiqueta(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && etiqueta.trim()) addMutation.mutate() }}
            inputProps={{ maxLength: 128 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setAgregando(false)}>{t('common.actions.cancel')}</Button>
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
        <DialogTitle>{t('vpn.rename')}</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus fullWidth sx={{ mt: 1 }}
            label={t('vpn.peerName')}
            value={nuevoNombre}
            onChange={(e) => setNuevoNombre(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && nuevoNombre.trim()) renameMutation.mutate() }}
            inputProps={{ maxLength: 128 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRenombrando(null)}>{t('common.actions.cancel')}</Button>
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

      {/* --- Alcance ----------------------------------------------------- */}
      <Dialog open={editandoAlcance} onClose={() => setEditandoAlcance(false)} fullWidth maxWidth="sm">
        <DialogTitle>¿A qué máquinas llega «{red.name}»?</DialogTitle>
        <DialogContent>
          <ErrorAlert error={error} onClose={() => setError(null)} />
          <SelectorDeMaquinas
            seleccionadas={maquinas}
            onChange={setMaquinas}
            ownerUserId={red.owner_user_id}
          />
          <Alert severity="info" sx={{ mt: 2 }}>
            El cambio se aplica al instante en el firewall. Los integrantes además tienen que volver
            a bajar su configuración: la lista de destinos viaja adentro del archivo.
          </Alert>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditandoAlcance(false)}>{t('common.actions.cancel')}</Button>
          <Button
            variant="contained"
            disabled={alcanceMutation.isPending}
            onClick={() => alcanceMutation.mutate()}
          >
            Guardar
          </Button>
        </DialogActions>
      </Dialog>

      {/* --- Bajas ------------------------------------------------------- */}
      <ConfirmDialog
        open={Boolean(aBorrar)}
        title={t('vpn.deletePeer')}
        message={<>
          <b>{aBorrar?.label}</b> pierde el acceso de inmediato y su configuración deja de servir.
          Si más adelante lo volvés a agregar, va a recibir claves y dirección nuevas.
        </>}
        confirmLabel={t('common.actions.delete')}
        loading={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setABorrar(null)}
      />

      <ConfirmDialog
        open={borrarRed}
        title={t('vpn.deleteNetwork')}
        message={<>
          Se eliminan la red <b>{red.name}</b> y sus {peers.length} integrante(s). Todos pierden
          el acceso y sus configuraciones dejan de servir. No se puede deshacer.
        </>}
        confirmText={red.name}
        confirmLabel={t('vpn.deleteNetwork')}
        loading={deleteNetworkMutation.isPending}
        onConfirm={() => deleteNetworkMutation.mutate()}
        onClose={() => setBorrarRed(false)}
      />

      {toast}
    </Box>
  )
}
