import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, AlertTitle, Box, Button, Card, CardContent, Chip, Dialog, DialogActions,
  DialogContent, DialogContentText, DialogTitle, Divider, Grid2 as Grid, MenuItem,
  Radio, Stack, Table, TableBody, TableCell, TableRow, TextField, Typography
} from '@mui/material'
import { networkApi } from '../../../api/endpoints'
import { errorMessage } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'

/**
 * El modo de operación del panel: proveedor o laboratorio.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ ESTÁ EN «AJUSTES» Y NO EN «BRIDGES DE RED»
 * ------------------------------------------------------------------------
 *
 * Vivió abajo de la grilla de bridges, con el argumento de que es topología y no
 * identidad del producto. El argumento era correcto y la ubicación igual estaba
 * mal: **nadie la encontraba**. Quien buscaba «cómo pongo esto en modo casero»
 * entraba a Ajustes, no a una pantalla que se llama por un objeto de red; y al
 * no encontrarlo ahí, terminaba en «Pool de IPs» confundiendo el botón que
 * migra máquinas a NAT con un interruptor de modo.
 *
 * Esto se elige UNA vez, al instalar, y no se vuelve a tocar. Eso lo pone junto
 * al resto de lo que se configura al principio, no junto a lo que se administra
 * todos los días. En «Bridges de red» queda un aviso de una línea que dice en
 * qué modo está el panel y linkea acá, que es lo que esa pantalla necesita de
 * verdad —un bridge NAT sin «IP de salida» es un error en un modo y lo normal en
 * el otro.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ EL FORMULARIO ES UNO SOLO Y SE GUARDA ENTERO
 * ------------------------------------------------------------------------
 *
 * Alternar de modo sin cargar la interfaz de salida deja a las máquinas sin
 * internet; cargarla sin la dirección de publicación las deja sin puertos. Son
 * decisiones de un solo movimiento, y partirlas en tres controles con guardado
 * independiente sería invitar a dejar el panel a mitad de camino —que desde la
 * pantalla se ve igual que uno que funciona.
 */

type Form = {
  operation_mode: 'provider' | 'homelab'
  uplink_interface: string
  publish_address: string
  public_hostname: string
  trusted_cidrs: string
  public_port_max: string
  reserved_host_ports: string
  vpn_endpoint_host: string
  vpn_mtu: string
}

const VACIO: Form = {
  operation_mode: 'provider',
  uplink_interface: '',
  publish_address: '',
  public_hostname: '',
  trusted_cidrs: '',
  public_port_max: '',
  reserved_host_ports: '',
  vpn_endpoint_host: '',
  vpn_mtu: ''
}

export function ModoDeOperacionCard () {
  const t = useT()
  const qc = useQueryClient()
  const { setToast, toast } = useToast()

  const [form, setForm] = useState<Form>(VACIO)
  const [confirmar, setConfirmar] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [avisos, setAvisos] = useState<string[]>([])

  const estado = useQuery({ queryKey: qk.operationMode, queryFn: () => networkApi.mode.get() })

  // Las interfaces del host se piden SIEMPRE y no sólo en laboratorio: la
  // interfaz de salida también se puede pisar en modo proveedor (deja de estar
  // escrita a mano en el generador), y sin la lista el campo sería un texto
  // libre donde un typo no falla al guardar —falla después, con las máquinas
  // sin internet y nada que lo relacione con este formulario.
  const interfaces = useQuery({
    queryKey: qk.hostInterfaces,
    queryFn: () => networkApi.mode.hostInterfaces(),
    staleTime: 60_000,
    // Un host donde `ip -j` no exista deja el campo como texto libre. Perder la
    // ayuda no puede impedir configurar el panel.
    retry: false
  })

  // El formulario se siembra con los valores CRUDOS, no con los efectivos: hay
  // que poder distinguir «vacío, usá el default del modo» de «cargado con el
  // mismo valor que el default». Con los efectivos, abrir y guardar sin tocar
  // nada convertiría cada default en un valor fijo para siempre.
  const cargado = estado.data
  useEffect(() => {
    if (!cargado) return
    setForm({
      operation_mode: cargado.operation_mode,
      uplink_interface: cargado.uplink_interface || '',
      publish_address: cargado.publish_address_raw || '',
      public_hostname: cargado.public_hostname_raw || '',
      trusted_cidrs: cargado.trusted_cidrs || '',
      public_port_max: cargado.public_port_max ? String(cargado.public_port_max) : '',
      reserved_host_ports: cargado.reserved_host_ports || '',
      vpn_endpoint_host: cargado.vpn_endpoint_host || '',
      vpn_mtu: cargado.vpn_mtu ? String(cargado.vpn_mtu) : ''
    })
  }, [cargado])

  const guardar = useMutation({
    mutationFn: () => networkApi.mode.update({
      operation_mode: form.operation_mode,
      uplink_interface: form.uplink_interface.trim(),
      publish_address: form.publish_address.trim(),
      public_hostname: form.public_hostname.trim(),
      trusted_cidrs: form.trusted_cidrs.trim(),
      public_port_max: form.public_port_max ? Number(form.public_port_max) : null,
      reserved_host_ports: form.reserved_host_ports.trim(),
      vpn_endpoint_host: form.vpn_endpoint_host.trim(),
      vpn_mtu: form.vpn_mtu ? Number(form.vpn_mtu) : null
    }),
    onSuccess: (r) => {
      setError(null)
      setAvisos(r.warnings || [])
      setConfirmar(false)
      setToast(t('modo.toast.saved'))
      // Todo lo que dependa del modo tiene que repintarse en el acto: el menú,
      // el asistente de alta, la pantalla del pool y el detalle de cada VM.
      qc.invalidateQueries({ queryKey: qk.operationMode })
      qc.invalidateQueries({ queryKey: qk.networkOptions })
      qc.invalidateQueries({ queryKey: qk.dedicatedIp })
      qc.invalidateQueries({ queryKey: qk.bridges })
    },
    onError: (e) => { setError(errorMessage(e)); setConfirmar(false) }
  })

  // Sólo cuando el superadministrador puede cambiarlo: el backend recorta la
  // respuesta para los demás, y sin `effective` no hay formulario que mostrar.
  if (!estado.data || !estado.data.effective) return null

  const efectivo = estado.data.effective
  const esLaboratorio = form.operation_mode === 'homelab'
  const cambiaModo = form.operation_mode !== estado.data.operation_mode
  const faltanObligatorios = esLaboratorio && (!form.uplink_interface.trim() || !form.publish_address.trim())

  // Las direcciones que ofrece el desplegable de «dirección de publicación»: las
  // de la interfaz elegida primero, porque publicar sobre una dirección que no
  // está en la interfaz de salida es el error fácil de cometer y difícil de ver.
  const listaInterfaces = interfaces.data || []
  const deLaElegida = listaInterfaces.find((i) => i.name === form.uplink_interface)
  const direcciones = [
    ...(deLaElegida ? deLaElegida.addresses.map((a) => a.address) : []),
    ...listaInterfaces.filter((i) => i.name !== form.uplink_interface).flatMap((i) => i.addresses.map((a) => a.address))
  ]

  return (
    <Card variant="outlined" sx={{ mb: 3 }}>
      <CardContent>
        <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
          <Typography variant="h6">{t('modo.title')}</Typography>
          <Chip
            size="small"
            color={estado.data.operation_mode === 'homelab' ? 'secondary' : 'primary'}
            label={estado.data.operation_mode === 'homelab' ? t('modo.homelab') : t('modo.provider')}
          />
          {estado.data.operation_mode_changed_at && (
            <Typography variant="caption" color="text.secondary">
              {t('modo.since', { fecha: new Date(estado.data.operation_mode_changed_at).toLocaleDateString() })}
            </Typography>
          )}
        </Stack>

        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {t('modo.intro')}
        </Typography>

        <ErrorAlert error={error} />

        {avisos.length > 0 && (
          <Alert severity="warning" sx={{ mb: 2 }} onClose={() => setAvisos([])}>
            <AlertTitle>{t('modo.warningsTitle')}</AlertTitle>
            <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
              {avisos.map((a, i) => <li key={i}>{a}</li>)}
            </Box>
          </Alert>
        )}

        {/* Dos tarjetas y no un desplegable. Un `select` de dos opciones esconde
            la mitad de la decisión detrás de un clic: hay que abrirlo para
            enterarse de que existe la otra, y la diferencia entre las dos —que
            es lo único que importa acá— no se lee en ninguna parte hasta
            después de elegir. Con las dos a la vista, la pantalla se explica
            sola y el modo vigente se ve de un vistazo. */}
        <Box role="radiogroup" aria-label={t('modo.field.mode')} sx={{ mb: 2 }}>
          <Grid container spacing={2}>
            {(['provider', 'homelab'] as const).map((modo) => {
              const elegido = form.operation_mode === modo
              return (
                <Grid size={{ xs: 12, sm: 6 }} key={modo}>
                  <Card
                    variant="outlined"
                    role="radio"
                    aria-checked={elegido}
                    tabIndex={0}
                    onClick={() => setForm({ ...form, operation_mode: modo })}
                    onKeyDown={(e) => {
                      if (e.key === ' ' || e.key === 'Enter') {
                        e.preventDefault()
                        setForm({ ...form, operation_mode: modo })
                      }
                    }}
                    sx={{
                      cursor: 'pointer',
                      height: '100%',
                      borderColor: elegido ? 'primary.main' : 'divider',
                      // Dos señales y no solo el color: en un monitor con poco
                      // contraste, o para quien no distingue el azul, un borde
                      // de 1px teñido no alcanza para saber cuál está elegido.
                      borderWidth: elegido ? 2 : 1,
                      bgcolor: elegido ? 'action.selected' : undefined
                    }}
                  >
                    <CardContent sx={{ py: 1.5 }}>
                      <Stack direction="row" spacing={1} alignItems="flex-start">
                        <Radio checked={elegido} size="small" tabIndex={-1} sx={{ p: 0, mt: 0.25 }} />
                        <Box>
                          <Typography variant="subtitle2">
                            {modo === 'homelab' ? t('modo.homelab') : t('modo.provider')}
                          </Typography>
                          <Typography variant="body2" color="text.secondary">
                            {modo === 'homelab' ? t('modo.help.homelab') : t('modo.help.provider')}
                          </Typography>
                        </Box>
                      </Stack>
                    </CardContent>
                  </Card>
                </Grid>
              )
            })}
          </Grid>
        </Box>

        <Grid container spacing={2}>
          <Grid size={{ xs: 12, md: 6 }}>
            <TextField
              select={listaInterfaces.length > 0}
              fullWidth
              required={esLaboratorio}
              label={t('modo.field.uplink')}
              value={form.uplink_interface}
              onChange={(e) => setForm({ ...form, uplink_interface: e.target.value })}
              helperText={t('modo.help.uplink', { efectivo: efectivo.uplink_interface || '—' })}
            >
              {/* La opción vacía es la que devuelve el campo al default del modo.
                  Sin ella, elegir una interfaz sería irreversible desde la
                  pantalla: no habría forma de volver a «lo que diga el .env». */}
              <MenuItem value="">{t('modo.useDefault')}</MenuItem>
              {listaInterfaces.map((i) => (
                <MenuItem key={i.name} value={i.name}>
                  {i.name} — {i.addresses.map((a) => a.address).join(', ')}
                </MenuItem>
              ))}
            </TextField>
          </Grid>

          {esLaboratorio && (
            <>
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  select={direcciones.length > 0}
                  fullWidth required
                  label={t('modo.field.publish')}
                  value={form.publish_address}
                  onChange={(e) => setForm({ ...form, publish_address: e.target.value })}
                  helperText={t('modo.help.publish')}
                >
                  <MenuItem value="">—</MenuItem>
                  {direcciones.map((d) => <MenuItem key={d} value={d}>{d}</MenuItem>)}
                </TextField>
              </Grid>

              {/* La OTRA direccion, y por eso va pegada a la de arriba: aquella
                  es donde el firewall recibe -- una IP, porque va cruda adentro
                  de una regla de nftables -- y esta es lo que se le dice a una
                  persona que no esta en la casa. Sin este campo, el panel le
                  mostraba a un cliente remoto la IP privada del servidor. */}
              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  fullWidth label={t('modo.field.publicHostname')}
                  value={form.public_hostname}
                  placeholder={efectivo.vpn_endpoint_host}
                  onChange={(e) => setForm({ ...form, public_hostname: e.target.value })}
                  helperText={t('modo.help.publicHostname')}
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  fullWidth label={t('modo.field.trusted')} value={form.trusted_cidrs}
                  placeholder="192.168.1.0/24"
                  onChange={(e) => setForm({ ...form, trusted_cidrs: e.target.value })}
                  helperText={t('modo.help.trusted')}
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  fullWidth label={t('modo.field.portMax')} value={form.public_port_max}
                  type="number" placeholder={String(efectivo.public_port_max)}
                  onChange={(e) => setForm({ ...form, public_port_max: e.target.value })}
                  helperText={t('modo.help.portMax', { efectivo: efectivo.public_port_max })}
                />
              </Grid>

              <Grid size={{ xs: 12, md: 6 }}>
                <TextField
                  fullWidth label={t('modo.field.reserved')} value={form.reserved_host_ports}
                  placeholder="8096, 32400"
                  onChange={(e) => setForm({ ...form, reserved_host_ports: e.target.value })}
                  helperText={t('modo.help.reserved', { lista: efectivo.reserved_host_ports.join(', ') || '—' })}
                />
              </Grid>
            </>
          )}

          <Grid size={{ xs: 12 }}><Divider textAlign="left"><Typography variant="caption">{t('modo.vpnSection')}</Typography></Divider></Grid>

          <Grid size={{ xs: 12, md: 6 }}>
            <TextField
              fullWidth label={t('modo.field.vpnEndpoint')} value={form.vpn_endpoint_host}
              placeholder={efectivo.vpn_endpoint_host}
              onChange={(e) => setForm({ ...form, vpn_endpoint_host: e.target.value })}
              helperText={t('modo.help.vpnEndpoint', { efectivo: efectivo.vpn_endpoint_host })}
            />
          </Grid>

          <Grid size={{ xs: 12, md: 6 }}>
            <TextField
              fullWidth label={t('modo.field.vpnMtu')} value={form.vpn_mtu} type="number"
              placeholder={String(efectivo.vpn_mtu)}
              onChange={(e) => setForm({ ...form, vpn_mtu: e.target.value })}
              helperText={t('modo.help.vpnMtu', { efectivo: efectivo.vpn_mtu })}
            />
          </Grid>
        </Grid>

        {/* Lo que está rigiendo AHORA, que no es lo mismo que lo que dice el
            formulario: la mitad de los campos puede estar vacía y resolverse por
            default. Sin esta tabla, saber con qué MTU sale un .conf de VPN
            obligaría a leer el .env por SSH. */}
        <Box sx={{ overflowX: 'auto', mt: 2 }}>
          <Table size="small">
            <TableBody>
              <TableRow>
                <TableCell>{t('modo.eff.egress')}</TableCell>
                <TableCell>
                  <code>{efectivo.uplink_interface || '—'}</code>{' '}
                  {efectivo.uses_masquerade ? t('modo.eff.masquerade') : t('modo.eff.snat')}
                </TableCell>
              </TableRow>
              <TableRow>
                <TableCell>{t('modo.eff.publish')}</TableCell>
                <TableCell><code>{efectivo.publish_address || t('modo.eff.perVm')}</code></TableCell>
              </TableRow>
              <TableRow>
                <TableCell>{t('modo.eff.publicHostname')}</TableCell>
                <TableCell><code>{efectivo.public_hostname || '—'}</code></TableCell>
              </TableRow>
              <TableRow>
                <TableCell>{t('modo.eff.trusted')}</TableCell>
                <TableCell><code>{efectivo.trusted_cidrs.join(', ') || '—'}</code></TableCell>
              </TableRow>
              <TableRow>
                <TableCell>{t('modo.eff.markRouting')}</TableCell>
                <TableCell>{efectivo.uses_mark_routing ? t('modo.eff.yes') : t('modo.eff.no')}</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>{t('modo.eff.vpn')}</TableCell>
                <TableCell><code>{efectivo.vpn_endpoint_host}</code> · MTU {efectivo.vpn_mtu}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </Box>

        <Stack direction="row" spacing={1} sx={{ mt: 2 }} flexWrap="wrap" useFlexGap>
          <Button
            variant="contained"
            disabled={guardar.isPending || faltanObligatorios}
            onClick={() => (cambiaModo ? setConfirmar(true) : guardar.mutate())}
          >
            {t('common.actions.save')}
          </Button>
          {faltanObligatorios && (
            <Typography variant="caption" color="error" sx={{ alignSelf: 'center' }}>
              {t('modo.missingRequired')}
            </Typography>
          )}
        </Stack>
      </CardContent>

      {/* La confirmación aparece SÓLO cuando cambia el modo, no en cada guardado.
          Corregir el MTU de la VPN no merece un diálogo; alternar el modo reescribe
          el firewall entero y cambia qué producto es este panel para todos sus
          usuarios a la vez. */}
      <Dialog open={confirmar} onClose={() => setConfirmar(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('modo.confirmTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText component="div">
            {form.operation_mode === 'homelab' ? t('modo.confirmToHomelab') : t('modo.confirmToProvider')}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmar(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" color="warning" disabled={guardar.isPending} onClick={() => guardar.mutate()}>
            {t('modo.confirmAction')}
          </Button>
        </DialogActions>
      </Dialog>

      {toast}
    </Card>
  )
}
