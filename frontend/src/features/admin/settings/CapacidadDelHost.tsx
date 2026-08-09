import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, FormControlLabel, Grid2 as Grid,
  LinearProgress, Stack, Switch, TextField, Typography
} from '@mui/material'

import { hostApi, type CapacityLimits } from '../../../api/endpoints'
import { qk } from '../../../shared/queryKeys'
import { errorMessage } from '../../../shared/errorMessage'
import { gb } from '../../../shared/format'
import { useT } from '../../../i18n/t'

/**
 * Los topes de capacidad del host, con el estado real al lado.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ CADA TOPE SE MUESTRA CONTRA EL NÚMERO REAL
 * ------------------------------------------------------------------------
 *
 * Un tope es un número suelto: «155648» no dice nada por sí solo, y nadie se
 * acuerda de cuánta RAM tiene el servidor cuando está mirando un formulario. El
 * error que esta pantalla tiene que hacer imposible es el tope fuera de la
 * realidad —el que quedó en 3000 después de agrandar el disco, o el que alguien
 * subió a 900000 de memoria—, y eso no se detecta leyendo el campo: se detecta
 * viéndolo al lado del hierro que hay.
 *
 * Por eso cada campo lleva debajo cuánto tiene el host de verdad, y arriba hay
 * tres barras con lo comprometido. Es la misma idea que el «estado efectivo» del
 * registro: mostrar lo que realmente pasa, no lo que dice el interruptor.
 */

/** Una barra de uso con su rótulo. `total` es el tope efectivo, no el del host. */
function Barra ({ label, usado, total, formato }: {
  label: string
  usado: number
  total: number
  formato: (n: number) => string
}) {
  const pct = total > 0 ? Math.min(100, (usado / total) * 100) : 0
  // Tres colores y no un gradiente: lo único que hay que poder leer de un
  // vistazo es «tranquilo / mirá esto / se llenó».
  const color = pct >= 90 ? 'error' : pct >= 70 ? 'warning' : 'primary'

  return (
    <Box>
      <Stack direction="row" justifyContent="space-between" sx={{ mb: 0.5 }}>
        <Typography variant="body2">{label}</Typography>
        <Typography variant="body2" color="text.secondary">
          {formato(usado)} / {formato(total)}
        </Typography>
      </Stack>
      <LinearProgress variant="determinate" value={pct} color={color} sx={{ height: 8, borderRadius: 1 }} />
    </Box>
  )
}

export function CapacidadDelHost ({ onError }: { onError: (m: string | null) => void }) {
  const t = useT()
  const qc = useQueryClient()

  const query = useQuery({ queryKey: qk.hostCapacity, queryFn: hostApi.capacity })

  const [form, setForm] = useState<CapacityLimits | null>(null)
  useEffect(() => {
    if (query.data?.topes) setForm(query.data.topes)
  }, [query.data])

  const guardar = useMutation({
    mutationFn: () => hostApi.setLimits(form!),
    onSuccess: () => {
      onError(null)
      qc.invalidateQueries({ queryKey: qk.hostCapacity })
    },
    onError: (e) => onError(errorMessage(e, t('admin.capacity.saveFailed')))
  })

  const host = query.data?.host
  const usado = query.data?.comprometido

  // Sin `host` la respuesta vino recortada: el endpoint solo manda el detalle a
  // quien tiene `settings.manage`. No debería pasar acá —la pestaña ya está
  // detrás de ese permiso— pero no se asume.
  if (!form || !host || !usado) return null

  const campo = (
    clave: keyof CapacityLimits,
    label: string,
    real: string
  ) => (
    <Grid size={{ xs: 12, sm: 6 }}>
      <TextField
        fullWidth type="number" label={label}
        value={form[clave] as number}
        onChange={(e) => setForm({ ...form, [clave]: Math.max(0, Number(e.target.value)) })}
        helperText={real}
      />
    </Grid>
  )

  return (
    <Stack spacing={2} sx={{ maxWidth: 720 }}>
      <Card>
        <CardContent>
          <Stack spacing={2.5}>
            <Typography variant="subtitle1">{t('admin.capacity.usageTitle')}</Typography>

            <Barra
              label={t('admin.capacity.vcpus')}
              usado={usado.vcpus} total={form.max_vcpus}
              formato={(n) => String(n)}
            />
            <Barra
              label={t('admin.capacity.memory')}
              usado={usado.memory_mb} total={form.max_memory_mb}
              formato={(n) => `${gb(n)} GB`}
            />
            <Barra
              label={t('admin.capacity.diskCommitted')}
              usado={usado.disk_gb} total={form.max_disk_gb}
              formato={(n) => `${n} GB`}
            />

            {/* El espacio real va aparte de las barras y con su propia
                explicación: NO es la misma medida que el disco prometido de
                arriba, y confundirlas es justamente lo que hace que un host con
                thin provisioning parezca vacío hasta el día que se llena. */}
            <Alert severity={host.disk_free_gb <= form.min_free_disk_gb ? 'error' : 'info'}>
              {t('admin.capacity.realFree', {
                free: host.disk_free_gb,
                total: host.disk_total_gb,
                floor: form.min_free_disk_gb
              })}
            </Alert>

            <Typography variant="caption" color="text.secondary">
              {t('admin.capacity.thinHint')}
            </Typography>
          </Stack>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          <Stack spacing={2.5}>
            <Typography variant="subtitle1">{t('admin.capacity.limitsTitle')}</Typography>

            <FormControlLabel
              control={
                <Switch
                  checked={form.enabled}
                  onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                />
              }
              label={t('admin.capacity.enabled')}
            />
            {!form.enabled && (
              <Alert severity="warning">{t('admin.capacity.disabledWarning')}</Alert>
            )}

            <Grid container spacing={2}>
              {campo('max_vcpus', t('admin.capacity.maxVcpus'), t('admin.capacity.hostHas', { value: `${host.vcpus} vCPU` }))}
              {campo('max_memory_mb', t('admin.capacity.maxMemory'), t('admin.capacity.hostHas', { value: `${gb(host.memory_mb)} GB` }))}
              {campo('max_disk_gb', t('admin.capacity.maxDisk'), t('admin.capacity.hostHas', { value: `${host.disk_total_gb} GB` }))}
              {campo('min_free_disk_gb', t('admin.capacity.minFreeDisk'), t('admin.capacity.minFreeHint'))}
            </Grid>

            {form.max_memory_mb > host.memory_mb && (
              <Alert severity="error">{t('admin.capacity.overRam')}</Alert>
            )}
            {form.max_disk_gb > host.disk_total_gb && (
              <Alert severity="error">{t('admin.capacity.overDisk')}</Alert>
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
  )
}
