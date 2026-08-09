import { useState } from 'react'
import {
  Box, Paper, Stack, Typography, IconButton, Button, Checkbox, FormControlLabel,
  Tooltip, Divider, Snackbar
} from '@mui/material'
import WarningIcon from '@mui/icons-material/WarningAmberRounded'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import { useProvisioningStore, sshCommand, rdpTarget, type OneTimeCredentials } from './provisioningStore'
import { useT } from '../../i18n/t'


/**
 * Credenciales iniciales de una VM recién creada. Se ven UNA sola vez.
 *
 * El panel guarda solo el hash de la contraseña, así que esto es literalmente
 * la única oportunidad de copiarla: al salir de la página o refrescar, el store
 * en memoria se vacía y no hay forma de recuperarla (habría que entrar por VNC
 * y cambiarla desde adentro).
 *
 * Por eso el cartel no se cierra con una X ni haciendo clic afuera: hay que
 * tildar el acuse y recién ahí se habilita el botón. Es deliberadamente un paso
 * más de fricción que un `<Alert onClose>`, que se cierra sin leer.
 */

function Field ({ label, value, mono, onCopy }: {
  label: string
  value: string
  mono?: boolean
  onCopy: (v: string) => void
}) {
  const tr = useT()
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="caption" sx={{ color: (t) => t.palette.banner.textMuted, display: 'block' }}>{label}</Typography>
      <Stack direction="row" spacing={0.5} alignItems="center" sx={{ minWidth: 0 }}>
        <Typography
          sx={{
            fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined,
            fontSize: mono ? 17 : 15,
            fontWeight: mono ? 600 : 500,
            wordBreak: 'break-all',
            // Fondo propio: sobre un cartel ámbar, un texto suelto se pierde.
            bgcolor: mono ? (t) => t.palette.banner.fieldBg : undefined,
            px: mono ? 1 : 0,
            py: mono ? 0.25 : 0,
            borderRadius: 1
          }}
        >
          {value}
        </Typography>
        <Tooltip title={tr('vms.credentials.copy')}>
          <IconButton size="small" onClick={() => onCopy(value)} aria-label={`copiar ${label}`}>
            <ContentCopyIcon sx={{ fontSize: 16 }} />
          </IconButton>
        </Tooltip>
      </Stack>
    </Box>
  )
}

export function CredentialsBanner ({ creds }: { creds: OneTimeCredentials }) {
  const tr = useT()
  const forget = useProvisioningStore((s) => s.forgetCredentials)
  const [acknowledged, setAcknowledged] = useState(false)
  const [copied, setCopied] = useState(false)

  function copy (v: string) {
    navigator.clipboard.writeText(v).then(() => setCopied(true)).catch(() => {})
  }

  const ssh = sshCommand(creds)
  const rdp = rdpTarget(creds)

  return (
    <Paper
      elevation={0}
      sx={{
        mb: 3,
        border: '2px solid',
        borderColor: (t) => t.palette.banner.border,
        bgcolor: (t) => t.palette.banner.bg,
        borderRadius: 2,
        overflow: 'hidden'
      }}
    >
      <Stack direction="row" spacing={1.5} alignItems="center" sx={{ bgcolor: (t) => t.palette.banner.headerBg, px: 2, py: 1 }}>
        <WarningIcon sx={{ color: (t) => t.palette.banner.headerText }} />
        <Typography variant="subtitle1" fontWeight={700} sx={{ color: (t) => t.palette.banner.headerText }}>
          Guardá esto ahora: no se vuelve a mostrar
        </Typography>
      </Stack>

      <Box sx={{ p: 2 }}>
        <Typography variant="body2" sx={{ mb: 2, color: (t) => t.palette.banner.text }}>
          El panel no almacena la contraseña, solo su hash. Si cerrás esta página o
          refrescás el navegador, <b>{tr('vms.credentials.lostForever')}</b> y solo vas a poder entrar
          por la consola VNC para cambiarla desde adentro.
        </Typography>

        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          spacing={{ xs: 1.5, sm: 4 }}
          sx={{ mb: 2 }}
          divider={<Divider orientation="vertical" flexItem sx={{ display: { xs: 'none', sm: 'block' } }} />}
        >
          <Field label={tr('vms.credentials.user')} value={creds.username} mono onCopy={copy} />
          {creds.password
            ? <Field label={tr('vms.credentials.initialPassword')} value={creds.password} mono onCopy={copy} />
            : (
              <Box>
                <Typography variant="caption" sx={{ color: (t) => t.palette.banner.textMuted, display: 'block' }}>
                  Contraseña
                </Typography>
                <Typography variant="body2" sx={{ fontWeight: 500 }}>
                  Sin contraseña: el acceso es por tu clave SSH
                </Typography>
              </Box>
              )}
        </Stack>

        {ssh && (
          <Box sx={{ mb: 2 }}>
            <Field label={tr('vms.credentials.ssh')} value={ssh} mono onCopy={copy} />
          </Box>
        )}
        {rdp && (
          <Box sx={{ mb: 2 }}>
            <Field label={tr('vms.credentials.rdp')} value={rdp} mono onCopy={copy} />
            <Typography variant="caption" sx={{ color: (t) => t.palette.banner.textMuted }}>
              Desde la pestaña «Acceso» podés bajar el archivo .rdp ya configurado.
            </Typography>
          </Box>
        )}

        {/* En NAT no hay comando de acceso que dar: `sshCommand` y `rdpTarget`
            devuelven null a propósito, porque la VM no es alcanzable desde
            internet. La IP privada se muestra igual —le sirve para configurar
            sus propios servicios y para que la encuentren sus vecinas— pero
            aclarando qué alcance tiene. */}
        {!creds.tienePublica && (
          <>
            {creds.host && (
              <Box sx={{ mb: 1 }}>
                <Field label={tr('vms.credentials.privateIp')} value={creds.host} mono onCopy={copy} />
                <Typography variant="caption" sx={{ color: (t) => t.palette.banner.textMuted }}>
                  Solo la ven las otras VMs de tu red interna.
                </Typography>
              </Box>
            )}
            <Typography variant="body2" sx={{ mb: 2, color: (t) => t.palette.banner.text }}>
              Esta VM <b>{tr('vms.credentials.noInternet')}</b>. Para entrar usá la{' '}
              <b>{tr('vms.credentials.vncConsole')}</b> o la <b>{tr('vms.credentials.panelTerminal')}</b>, desde la pestaña «Acceso»:
              las dos funcionan por fuera de la red del huésped, así que andan aunque la VM
              todavía no tenga red.
            </Typography>
          </>
        )}

        {creds.notes && (
          <Typography variant="body2" sx={{ mb: 2, color: (t) => t.palette.banner.text }}>{creds.notes}</Typography>
        )}

        <Divider sx={{ my: 1.5 }} />

        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems={{ sm: 'center' }}>
          <FormControlLabel
            control={
              <Checkbox
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                sx={{ color: (t) => t.palette.banner.accent, '&.Mui-checked': { color: (t) => t.palette.banner.accent } }}
              />
            }
            label={<Typography variant="body2">{tr('vms.credentials.saved')}</Typography>}
          />
          <Box sx={{ flexGrow: 1 }} />
          <Button
            variant="contained"
            color="warning"
            disabled={!acknowledged}
            onClick={forget}
          >
            Ocultar definitivamente
          </Button>
        </Stack>
      </Box>

      <Snackbar open={copied} autoHideDuration={1600} onClose={() => setCopied(false)} message={tr('common.actions.copied')} />
    </Paper>
  )
}
