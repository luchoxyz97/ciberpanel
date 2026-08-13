import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, CircularProgress, Dialog, DialogActions,
  DialogContent, DialogTitle, FormControlLabel, Stack, Switch, Table, TableBody,
  TableCell, TableHead, TableRow, Typography
} from '@mui/material'
import { networkApi, type DedicatedIpMigrationResult, type DedicatedIpVmRow } from '../../../api/endpoints'
import { errorMessage } from '../../../shared/errorMessage'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'

/**
 * El interruptor de la oferta de IP pública dedicada, y la migración a NAT de
 * las VMs que ya tienen una.
 *
 * Son DOS operaciones y por eso son dos controles: apagar la oferta es
 * instantáneo y se deshace con otro clic; migrar le cambia la dirección a
 * clientes reales y no se deshace -- la IP vuelve al pool y puede tomarla otra
 * cuenta. Meterlas en un mismo botón haría que la segunda pase de contrabando
 * con la primera.
 *
 * Vive en la pantalla del pool porque es donde ya se ve el efecto: acá están
 * las direcciones que este interruptor entrega y deja de entregar.
 */
export function DedicatedIpCard () {
  const t = useT()
  const qc = useQueryClient()

  const [dialogOpen, setDialogOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [resultado, setResultado] = useState<DedicatedIpMigrationResult | null>(null)

  const estado = useQuery({ queryKey: qk.dedicatedIp, queryFn: () => networkApi.dedicatedIp.get() })

  // El preview se pide al abrir el diálogo, no antes: es una foto del momento en
  // que alguien va a decidir, y tenerla vieja sería peor que no tenerla.
  const preview = useQuery({
    queryKey: qk.dedicatedIpPreview,
    queryFn: () => networkApi.dedicatedIp.migrationPreview(),
    enabled: dialogOpen
  })

  const toggle = useMutation({
    mutationFn: (enabled: boolean) => networkApi.dedicatedIp.toggle(enabled),
    onSuccess: () => {
      setError(null)
      qc.invalidateQueries({ queryKey: qk.dedicatedIp })
      // El asistente de alta deriva de acá si ofrece el check de IP pública.
      qc.invalidateQueries({ queryKey: qk.networkOptions })
    },
    onError: (e) => setError(errorMessage(e))
  })

  const migrar = useMutation({
    mutationFn: () => networkApi.dedicatedIp.migrate(),
    onSuccess: (r) => {
      setError(null)
      setResultado(r)
      qc.invalidateQueries({ queryKey: qk.ipPoolAll })
      qc.invalidateQueries({ queryKey: qk.dedicatedIp })
      qc.invalidateQueries({ queryKey: qk.dedicatedIpPreview })
      qc.invalidateQueries({ queryKey: qk.vms })
    },
    onError: (e) => setError(errorMessage(e))
  })

  const s = estado.data
  const encendido = Boolean(s?.dedicated_ip_enabled)
  const p = preview.data

  const cerrarDialogo = () => {
    setDialogOpen(false)
    setResultado(null)
  }

  const filaVm = (v: DedicatedIpVmRow) => (
    <TableRow key={v.vm_id}>
      <TableCell>{v.vm_name}</TableCell>
      <TableCell>{v.owner_email}</TableCell>
      <TableCell>{v.ip_address}</TableCell>
      <TableCell align="right">{Number(v.hourly_rate).toFixed(6)}</TableCell>
    </TableRow>
  )

  return (
    <Card sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="h6" gutterBottom>{t('ippool.dedicatedIp.title')}</Typography>

        <FormControlLabel
          control={
            <Switch
              checked={encendido}
              disabled={estado.isLoading || toggle.isPending}
              onChange={(e) => toggle.mutate(e.target.checked)}
            />
          }
          label={t('ippool.dedicatedIp.switch')}
        />
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
          {t('ippool.dedicatedIp.hint')}
        </Typography>

        {error && <Alert severity="error" onClose={() => setError(null)} sx={{ mb: 1 }}>{error}</Alert>}

        {/* Estado EFECTIVO y no solo la posición del interruptor: apagado no
            significa que ya no haya nadie con IP, y esa diferencia es justo la
            que lleva a creer que el corte ya está hecho cuando no lo está. */}
        {s && (
          encendido
            ? <Alert severity="success">{t('ippool.dedicatedIp.on', { n: s.assigned_public_ips })}</Alert>
            : (
              <Alert severity="warning">
                {t('ippool.dedicatedIp.off', {
                  date: s.dedicated_ip_disabled_at
                    ? new Date(s.dedicated_ip_disabled_at).toLocaleString()
                    : '—',
                  n: s.assigned_public_ips
                })}
              </Alert>
              )
        )}

        {s && s.legacy_dedicated_ip_vms > 0 && (
          <Alert severity="warning" sx={{ mt: 1 }}>
            {t('ippool.dedicatedIp.legacyWarning', { n: s.legacy_dedicated_ip_vms })}
          </Alert>
        )}

        {s && s.assigned_public_ips > 0 && (
          <Button sx={{ mt: 1.5 }} variant="outlined" onClick={() => setDialogOpen(true)}>
            {t('ippool.dedicatedIp.reviewButton')}
          </Button>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onClose={cerrarDialogo} maxWidth="md" fullWidth>
        <DialogTitle>{t('ippool.dedicatedIp.dialogTitle')}</DialogTitle>
        <DialogContent>
          {preview.isFetching && <CircularProgress size={22} />}

          {/* Ya se ejecutó: se muestra qué pasó VM por VM y no un "listo" a secas,
              porque una migración parcial es un resultado posible y normal. */}
          {resultado
            ? (
              <Stack spacing={1.5}>
                <Alert severity="success">
                  {t('ippool.dedicatedIp.doneMigrated', { n: resultado.migrated.length })}
                </Alert>
                {resultado.migrated.length > 0 && (
                  <Box sx={{ overflowX: 'auto' }}>
                    <Table size="small">
                      <TableHead>
                        <TableRow>
                          <TableCell>{t('ippool.dedicatedIp.colVm')}</TableCell>
                          <TableCell>{t('ippool.dedicatedIp.colFreedIp')}</TableCell>
                          <TableCell align="right">{t('ippool.dedicatedIp.colRate')}</TableCell>
                        </TableRow>
                      </TableHead>
                      <TableBody>
                        {resultado.migrated.map((m) => (
                          <TableRow key={m.vmId}>
                            <TableCell>{m.name}</TableCell>
                            <TableCell>{m.freedIp ?? '—'}</TableCell>
                            <TableCell align="right">
                              {m.oldRate.toFixed(6)} → {m.newRate.toFixed(6)}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </Box>
                )}
                {resultado.skipped.length > 0 && (
                  <Alert severity="warning">
                    {t('ippool.dedicatedIp.doneSkipped', { n: resultado.skipped.length })}
                    <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
                      {resultado.skipped.map((sk) => (
                        <li key={sk.vmId}>
                          {sk.name ?? `#${sk.vmId}`} — {t(`ippool.dedicatedIp.skip.${sk.skipped}`)}
                        </li>
                      ))}
                    </Box>
                  </Alert>
                )}
              </Stack>
              )
            : p
              ? (
                <Stack spacing={2}>
                  <Typography variant="body1">
                    <strong>{t('ippool.dedicatedIp.impact', { vms: p.summary.vms, clients: p.summary.clients })}</strong>
                  </Typography>

                  {p.summary.vms > 0 && (
                    <>
                      <Alert severity="warning">{t('ippool.dedicatedIp.irreversible')}</Alert>
                      <Box sx={{ overflowX: 'auto' }}>
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell>{t('ippool.dedicatedIp.colVm')}</TableCell>
                              <TableCell>{t('ippool.dedicatedIp.colOwner')}</TableCell>
                              <TableCell>{t('ippool.dedicatedIp.colIp')}</TableCell>
                              <TableCell align="right">{t('ippool.dedicatedIp.colRate')}</TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>{p.eligible.map(filaVm)}</TableBody>
                        </Table>
                      </Box>
                    </>
                  )}

                  {p.summary.vms === 0 && (
                    <Alert severity="info">{t('ippool.dedicatedIp.nothingEligible')}</Alert>
                  )}

                  {p.legacy_blocked.length > 0 && (
                    <>
                      <Alert severity="warning">
                        {t('ippool.dedicatedIp.legacyBlocked', { n: p.legacy_blocked.length })}
                      </Alert>
                      <Box sx={{ overflowX: 'auto' }}>
                        <Table size="small">
                          <TableHead>
                            <TableRow>
                              <TableCell>{t('ippool.dedicatedIp.colVm')}</TableCell>
                              <TableCell>{t('ippool.dedicatedIp.colOwner')}</TableCell>
                              <TableCell>{t('ippool.dedicatedIp.colIp')}</TableCell>
                              <TableCell align="right">{t('ippool.dedicatedIp.colRate')}</TableCell>
                            </TableRow>
                          </TableHead>
                          <TableBody>{p.legacy_blocked.map(filaVm)}</TableBody>
                        </Table>
                      </Box>
                    </>
                  )}
                </Stack>
                )
              : null}
        </DialogContent>
        <DialogActions>
          <Button onClick={cerrarDialogo}>
            {resultado ? t('common.actions.close') : t('common.actions.cancel')}
          </Button>
          {!resultado && (
            <Button
              color="warning"
              variant="contained"
              disabled={!p || p.summary.vms === 0 || migrar.isPending}
              onClick={() => migrar.mutate()}
            >
              {migrar.isPending ? t('common.state.applying') : t('ippool.dedicatedIp.confirmMigrate')}
            </Button>
          )}
        </DialogActions>
      </Dialog>
    </Card>
  )
}
