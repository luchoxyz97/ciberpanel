import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Button, Card, CardContent, Chip, MenuItem, Stack, TextField, Typography
} from '@mui/material'
import { apiRequest } from '../../../api/client'
import { errorMessage } from '../../../shared/errorMessage'

/**
 * Cómo se cobra: la pasarela, o a mano.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ EL INTERRUPTOR VIVE ACÁ Y NO EN EL `.env`
 * ------------------------------------------------------------------------
 *
 * Apagar Mercado Pago borrando `MP_ACCESS_TOKEN` parece lo mismo y no lo es:
 * sin token, el barrido de pagos pendientes deja de funcionar, así que un pago
 * hecho un minuto antes del apagado **no se acredita nunca** —plata cobrada y
 * tiempo no entregado—. Con este interruptor la pasarela deja de ofrecerse pero
 * lo que ya estaba en vuelo termina de conciliarse solo.
 *
 * ------------------------------------------------------------------------
 * «ENCENDIDA» Y «PUEDE COBRAR» SON DOS COSAS
 * ------------------------------------------------------------------------
 *
 * Por eso el chip de al lado. Con el modo en «pasarela» pero sin token
 * configurado, el interruptor se ve encendido y no cobra nada: el panel cae al
 * camino manual sin decir por qué. El chip lo dice.
 */

interface Ajustes {
  topup_mode: 'gateway' | 'manual'
  manual_topup_instructions: string | null
  payment_currency: string
  currency: string
  currency_position: 'prefix' | 'suffix'
  mp_configurado: boolean
}

export function ComoSeCobra ({ onError }: { onError: (m: string) => void }) {
  const qc = useQueryClient()
  const query = useQuery({
    queryKey: ['pagos', 'ajustes'],
    queryFn: () => apiRequest<Ajustes>('/payments/settings')
  })

  const [form, setForm] = useState<Ajustes | null>(null)
  useEffect(() => { if (query.data) setForm(query.data) }, [query.data])

  const guardar = useMutation({
    mutationFn: (cambios: Partial<Ajustes>) =>
      apiRequest<Ajustes>('/payments/settings', { method: 'PUT', body: cambios }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['pagos'] })
      // También lo que ve el cliente: es la misma configuración leída por
      // `/payments/methods`, y sin esto la pantalla del ciber sigue ofreciendo
      // el camino viejo hasta que alguien recarga.
      qc.invalidateQueries({ queryKey: ['ciber'] })
    },
    onError: (e) => onError(errorMessage(e, 'No se pudo guardar'))
  })

  if (!form) return null

  const d = query.data!
  const sucio = form.topup_mode !== d.topup_mode ||
    (form.manual_topup_instructions || '') !== (d.manual_topup_instructions || '') ||
    form.payment_currency !== d.payment_currency ||
    form.currency !== d.currency ||
    form.currency_position !== d.currency_position

  const pasarelaMuda = form.topup_mode === 'gateway' && !d.mp_configurado

  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="subtitle1" sx={{ mb: 1 }}>Cómo se cobra</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Apagá la pasarela <b>acá</b> y no borrando el token: sin token, un pago
          hecho justo antes del apagado no se acredita nunca. Con el interruptor,
          lo que ya está en vuelo termina de conciliarse.
        </Typography>

        <Stack spacing={2}>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <TextField
              select size="small" label="Método" value={form.topup_mode} sx={{ minWidth: 200 }}
              onChange={(e) => setForm({ ...form, topup_mode: e.target.value as Ajustes['topup_mode'] })}
            >
              <MenuItem value="gateway">Mercado Pago</MenuItem>
              <MenuItem value="manual">A mano (ticket o correo)</MenuItem>
            </TextField>
            <Chip
              size="small"
              color={d.mp_configurado ? 'success' : 'default'}
              variant="outlined"
              label={d.mp_configurado ? 'Token cargado' : 'Sin token'}
            />
          </Stack>

          {pasarelaMuda && (
            <Alert severity="warning">
              El método dice «Mercado Pago» pero no hay token configurado
              (<code>MP_ACCESS_TOKEN</code>), así que <b>no se puede cobrar</b>: el
              panel cae solo al camino manual. Cargá el token o poné el método en
              «a mano», para que lo que se ofrece coincida con lo que funciona.
            </Alert>
          )}

          <TextField
            fullWidth multiline minRows={2} size="small"
            label="Cómo pedir la carga a mano"
            value={form.manual_topup_instructions || ''}
            helperText="Sólo se muestra cuando la pasarela no está disponible. Vacío = un texto genérico."
            onChange={(e) => setForm({ ...form, manual_topup_instructions: e.target.value })}
          />

          {/* Las dos monedas juntas porque se confunden, y separadas en el texto
              porque no son lo mismo: una la valida Mercado Pago, la otra es lo
              que el panel escribe al lado de un número. */}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              size="small" label="Moneda de cobro" value={form.payment_currency} sx={{ flex: 1 }}
              helperText="La real, código ISO (ARS). Si está mal, Mercado Pago rechaza el pago."
              onChange={(e) => setForm({ ...form, payment_currency: e.target.value.toUpperCase() })}
            />
            <TextField
              size="small" label="Etiqueta" value={form.currency} sx={{ flex: 1 }}
              helperText="Lo que se escribe al lado del importe. Texto libre."
              onChange={(e) => setForm({ ...form, currency: e.target.value })}
            />
            <TextField
              select size="small" label="Dónde va" value={form.currency_position} sx={{ minWidth: 130 }}
              onChange={(e) => setForm({ ...form, currency_position: e.target.value as Ajustes['currency_position'] })}
            >
              <MenuItem value="prefix">Adelante ($ 100)</MenuItem>
              <MenuItem value="suffix">Atrás (100 $)</MenuItem>
            </TextField>
          </Stack>

          <Stack direction="row" justifyContent="flex-end">
            <Button variant="contained" disabled={!sucio || guardar.isPending}
              onClick={() => guardar.mutate(form)}>
              {guardar.isPending ? 'Guardando…' : 'Guardar'}
            </Button>
          </Stack>
        </Stack>
      </CardContent>
    </Card>
  )
}
