import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  Alert, Box, Button, Chip, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, Stack, Tab, Tabs, Typography
} from '@mui/material'
import DownloadIcon from '@mui/icons-material/DownloadOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import { vpnApi, type VpnPeer, type VpnPeerCredentials } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { useT } from '../../i18n/t'

/**
 * El QR y el `.conf` de un integrante.
 *
 * Se puede abrir en dos situaciones y las dos importan: recién creado (las
 * credenciales ya vienen en la respuesta del alta, sin pedir nada más) o más
 * tarde desde la lista (se piden a la API). Que el segundo caso exista es el
 * motivo por el que la clave privada se guarda cifrada en la base en vez de
 * mostrarse una sola vez: si se pierde el teléfono, se vuelve a escanear el
 * mismo QR en vez de dar de baja al integrante y crearlo de nuevo.
 */
export function CredencialesDialog ({ peer, precargadas, onClose }: {
  peer: VpnPeer
  /** Las que devolvió el alta, para no pedirlas de nuevo. */
  precargadas?: VpnPeerCredentials
  onClose: () => void
}) {
  const t = useT()
  const [tab, setTab] = useState(0)
  const [copiado, setCopiado] = useState(false)

  const query = useQuery({
    queryKey: ['vpn-credenciales', peer.id],
    queryFn: () => vpnApi.credentials(peer.id),
    enabled: !precargadas,
    // No se cachean: son credenciales, y el `AllowedIPs` cambia cuando el dueño
    // crea o borra una VM. Pedirlas de nuevo cuesta una llamada y evita entregar
    // una configuración desactualizada.
    gcTime: 0,
    staleTime: 0
  })

  const cred = precargadas ?? query.data

  async function copiar () {
    if (!cred) return
    await navigator.clipboard.writeText(cred.config)
    setCopiado(true)
    setTimeout(() => setCopiado(false), 2000)
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>{t('vpn.creds.title', { name: peer.label })}</DialogTitle>
      <DialogContent>
        <ErrorAlert error={query.isError ? errorMessage(query.error) : null} />

        {!cred
          ? <Box sx={{ display: 'flex', justifyContent: 'center', py: 6 }}><CircularProgress /></Box>
          : (
            <>
              <Tabs value={tab} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }}>
                <Tab label={t('vpn.qrCode')} />
                <Tab label={t('vpn.file')} />
              </Tabs>

              {tab === 0 && (
                <Stack alignItems="center" spacing={2}>
                  <Typography variant="body2" color="text.secondary" textAlign="center">
                    {t('vpn.creds.scanHelp')}
                    <b> {t('vpn.creds.scanSteps')}</b>.
                  </Typography>
                  <Box
                    component="img"
                    src={cred.qr}
                    alt={t('vpn.creds.qrAlt', { name: peer.label })}
                    sx={{ width: 320, maxWidth: '100%', imageRendering: 'pixelated', borderRadius: 1 }}
                  />
                </Stack>
              )}

              {tab === 1 && (
                <Stack spacing={2}>
                  <Typography variant="body2" color="text.secondary">
                    {t('vpn.creds.fileHelp')}
                  </Typography>
                  <Box
                    component="pre"
                    sx={{
                      m: 0, p: 1.5, borderRadius: 1, overflowX: 'auto',
                      bgcolor: 'action.hover', fontSize: 13, fontFamily: 'monospace'
                    }}
                  >
                    {cred.config}
                  </Box>
                </Stack>
              )}

              <Alert severity="info" sx={{ mt: 2 }}>
                {t('vpn.creds.reaches')}{' '}
                {cred.allowed_ips.length
                  ? <>{t('vpn.creds.theseDestinations')} {cred.allowed_ips.map((ip) => <Chip key={ip} size="small" label={ip} sx={{ mr: 0.5 }} />)}</>
                  : <b>{t('vpn.creds.reachesNothing')}</b>}
                {' '}{t('vpn.creds.newVmNote')}
              </Alert>
            </>
            )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t('common.actions.close')}</Button>
        <Button startIcon={<ContentCopyIcon />} disabled={!cred} onClick={copiar}>
          {copiado ? t('common.actions.copied') : t('common.actions.copy')}
        </Button>
        <Button
          variant="contained"
          startIcon={<DownloadIcon />}
          disabled={!cred}
          onClick={() => cred && vpnApi.downloadConfig(peer.id, cred.config_filename)}
        >
          {t('common.actions.download', { what: '.conf' })}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
