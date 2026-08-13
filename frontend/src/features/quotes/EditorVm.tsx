import {
  Alert, Box, Button, Card, CardActionArea, CardContent, Chip, FormControlLabel,
  FormLabel, Grid2 as Grid, MenuItem, Radio, RadioGroup, Stack, Switch, TextField, Typography
} from '@mui/material'

import { porPeriodo } from '../../shared/tarifas'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'
import { gb } from '../../shared/format'
import { tarifaHoraria } from '../../shared/tarifas'
import type { EditorProps } from './cotizables'

/**
 * El formulario de una máquina virtual dentro del simulador.
 *
 * Sigue la anatomía del asistente de alta (`features/vms/VmWizardPage.tsx`) a
 * propósito: es la pantalla que el usuario ya conoce, y cotizar tiene que
 * parecerse a crear.
 *
 * Dos diferencias deliberadas:
 *
 *  - **La red es un `RadioGroup` y no el checkbox del alta.** Acá elegir la
 *    privada tiene una consecuencia inmediata —obliga a sumar una red VPN— y eso
 *    merece verse como una elección entre dos opciones, no como una casilla que
 *    se deja sin marcar.
 *  - **«A medida» sólo aparece con `plans.manage`**, igual que en el alta: el
 *    backend lo rechaza de todas formas, y ofrecer un campo que va a dar 403 es
 *    peor que no ofrecerlo.
 */
export function EditorVm ({ item, onChange, catalog, customAllowed, items, enlazados, onEnlaces, onCrearRedYEnlazar, unidad }: EditorProps) {
  const t = useT()
  const { conMoneda } = useFormato()
  // El precio en la unidad que el presupuesto eligió arriba, no en meses.
  const enUnidad = (hourly: number) => conMoneda(
    porPeriodo(hourly, unidad, 1), catalog.settings.currency, catalog.settings.currency_position)
  const cfg = item.config as {
    plan_id?: number | null
    vcpus?: number
    memory_mb?: number
    disk_gb?: number
    public_ip?: boolean
  }

  const aMedida = !cfg.plan_id
  const plan = catalog.plans.find((p) => p.id === cfg.plan_id) || null
  const redes = items.filter((i) => i.kind === 'vpn_network')

  const { total } = tarifaHoraria({
    plan: plan as never,
    settings: catalog.settings,
    vcpus: cfg.vcpus ?? 1,
    memoryMb: cfg.memory_mb ?? 1024,
    diskGb: cfg.disk_gb ?? 20,
    publicIp: Boolean(cfg.public_ip)
  })

  const precioIp = plan?.effective_public_ip_price_per_hour ?? catalog.settings.price_per_public_ip_hour

  return (
    <Stack spacing={2}>
      {customAllowed && (
        <FormControlLabel
          control={
            <Switch
              checked={aMedida}
              onChange={(e) => onChange(e.target.checked
                // Al pasar a medida se arranca de los recursos del plan que
                // estaba elegido: así el precio no salta de golpe y se ve qué
                // cambia al mover cada número.
                ? { ...cfg, plan_id: null, vcpus: plan?.vcpus ?? 1, memory_mb: plan?.memory_mb ?? 2048, disk_gb: plan?.disk_gb ?? 20 }
                : { ...cfg, plan_id: catalog.plans[0]?.id ?? null })}
            />
          }
          label={t('quotes.vm.custom')}
        />
      )}

      {!aMedida && (
        <Box>
          <FormLabel sx={{ fontSize: 13, mb: 1, display: 'block' }}>{t('quotes.vm.plan')}</FormLabel>
          <Grid container spacing={1.5}>
            {catalog.plans.map((p) => (
              <Grid key={p.id} size={{ xs: 12, sm: 6, md: 4 }}>
                <Card variant="outlined" sx={{ borderColor: p.id === cfg.plan_id ? 'primary.main' : undefined, borderWidth: p.id === cfg.plan_id ? 2 : 1 }}>
                  <CardActionArea onClick={() => onChange({ ...cfg, plan_id: p.id })}>
                    <CardContent sx={{ py: 1.5 }}>
                      <Typography variant="subtitle2">{p.name}</Typography>
                      <Typography variant="caption" color="text.secondary" display="block">
                        {`${p.vcpus} vCPU · ${gb(p.memory_mb)} GB RAM · ${p.disk_gb} GB`}
                      </Typography>
                      <Typography variant="body2" fontWeight={500} sx={{ mt: 0.5 }}>
                        {enUnidad(p.price_per_hour)}
                      </Typography>
                    </CardContent>
                  </CardActionArea>
                </Card>
              </Grid>
            ))}
          </Grid>
        </Box>
      )}

      {aMedida && (
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, sm: 4 }}>
            <TextField fullWidth size="small" type="number" label={t('quotes.vm.vcpus')} value={cfg.vcpus ?? 1}
              onChange={(e) => onChange({ ...cfg, vcpus: Math.max(1, Number(e.target.value)) })} />
          </Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <TextField fullWidth size="small" type="number" label={t('quotes.vm.memoryMb')} value={cfg.memory_mb ?? 2048}
              onChange={(e) => onChange({ ...cfg, memory_mb: Math.max(512, Number(e.target.value)) })} />
          </Grid>
          <Grid size={{ xs: 12, sm: 4 }}>
            <TextField fullWidth size="small" type="number" label={t('quotes.vm.diskGb')} value={cfg.disk_gb ?? 20}
              onChange={(e) => onChange({ ...cfg, disk_gb: Math.max(5, Number(e.target.value)) })} />
          </Grid>
        </Grid>
      )}

      <Box>
        <FormLabel sx={{ fontSize: 13, display: 'block' }}>{t('quotes.vm.network')}</FormLabel>
        <RadioGroup
          value={cfg.public_ip ? 'public' : 'private'}
          onChange={(e) => onChange({ ...cfg, public_ip: e.target.value === 'public' })}
        >
          <FormControlLabel value="private" control={<Radio size="small" />} label={
            <Box>
              <Typography variant="body2">{t('quotes.vm.privateIp')}</Typography>
              <Typography variant="caption" color="text.secondary">{t('quotes.vm.privateIpHint')}</Typography>
            </Box>
          } />
          <FormControlLabel value="public" control={<Radio size="small" />} label={
            <Box>
              <Typography variant="body2">{t('quotes.vm.publicIp')}</Typography>
              <Typography variant="caption" color="text.secondary">
                {t('quotes.vm.publicIpHint', { price: enUnidad(precioIp), unit: t(`common.period.per.${unidad}`) })}
              </Typography>
            </Box>
          } />
        </RadioGroup>
      </Box>

      {/* La regla del caso de uso, hecha formulario: una máquina privada no es
          alcanzable desde ningún lado si no hay una red VPN que llegue a ella.
          El backend la exige igual; acá se ofrece el camino para cumplirla en un
          solo clic, en vez de mandar al usuario a otra tarjeta a adivinar. */}
      {!cfg.public_ip && (
        <Box>
          <TextField
            select fullWidth size="small"
            label={t('quotes.vm.reachedBy')}
            value={enlazados}
            slotProps={{ select: { multiple: true, renderValue: (v) => (v as string[]).map((r) => items.find((i) => i.ref === r)?.label || r).join(', ') } }}
            onChange={(e) => onEnlaces(typeof e.target.value === 'string' ? [e.target.value] : (e.target.value as unknown as string[]))}
            error={enlazados.length === 0}
            disabled={redes.length === 0}
          >
            {redes.map((r) => (
              <MenuItem key={r.ref} value={r.ref}>{r.label || r.ref}</MenuItem>
            ))}
          </TextField>
          {redes.length === 0 && (
            <Alert severity="warning" sx={{ mt: 1 }} action={
              <Button size="small" onClick={onCrearRedYEnlazar}>{t('quotes.vm.addNetwork')}</Button>
            }>
              {t('quotes.vm.noNetworksYet')}
            </Alert>
          )}
        </Box>
      )}

      <Box>
        <Chip size="small" label={`${enUnidad(total)} ${t(`common.period.per.${unidad}`)}`} />
      </Box>
    </Stack>
  )
}
