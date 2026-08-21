import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Divider, FormControlLabel, Grid2 as Grid,
  Stack, Switch, TextField, Typography
} from '@mui/material'
import { apiRequest } from '../../../api/client'
import { errorMessage } from '../../../shared/errorMessage'

/**
 * El presupuesto de hierro de cada clase.
 *
 * Va acá, al lado de los topes del host, porque contestan la misma pregunta
 * desde los dos lados: aquellos dicen cuánto hierro HAY, éstos cuánto le toca a
 * cada clase. Mirar uno sin el otro no sirve para decidir nada — un tope de 22
 * sesiones pagas no significa nada si no se sabe que el host da para 35.
 *
 * Lo que NO se configura acá es la cola, y es deliberado: su largo es el
 * RESULTADO de este presupuesto y de la demanda. Un campo «largo máximo de
 * cola» permitiría prometer esperas cortas sin tener con qué cumplirlas.
 */

interface Clase {
  clave: string
  nombre: string
  max_sesiones: number
  max_vcpus: number
  max_memoria_mb: number
  minutos_por_sesion: number
  permite_windows: boolean
  permite_extender: boolean
  acredita_sobrante: boolean
  enabled: boolean
  ocupado: { sesiones: number, vcpus: number, memoria_mb: number } | null
  en_cola: number
}

export function PresupuestoDeClases ({ onError }: { onError: (m: string) => void }) {
  const qc = useQueryClient()
  const query = useQuery({ queryKey: ['clases'], queryFn: () => apiRequest<Clase[]>('/clases') })

  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="subtitle1">Reparto del hierro</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Cuánto le toca a cada clase. De acá sale el largo de cada cola: si la
          fila paga se alarga, se corre esta línea — la cola no se configura.
          Las clases <b>no se prestan hierro</b>: lo que sobra en una no lo toma
          la otra, y eso es lo que hace que la promesa paga sea una promesa.
        </Typography>

        <Stack spacing={2} divider={<Divider />}>
          {(query.data || []).map((c) => (
            <ClaseForm key={c.clave} clase={c} onError={onError}
              onSaved={() => qc.invalidateQueries({ queryKey: ['clases'] })} />
          ))}
        </Stack>
      </CardContent>
    </Card>
  )
}

function ClaseForm ({ clase, onError, onSaved }: {
  clase: Clase, onError: (m: string) => void, onSaved: () => void
}) {
  const [form, setForm] = useState(clase)
  const [avisos, setAvisos] = useState<string[]>([])
  useEffect(() => { setForm(clase) }, [clase])

  const guardar = useMutation({
    mutationFn: () => apiRequest<{ avisos: string[] }>(`/clases/${clase.clave}`, {
      method: 'PUT',
      body: {
        max_sesiones: Number(form.max_sesiones),
        max_vcpus: Number(form.max_vcpus),
        max_memoria_mb: Number(form.max_memoria_mb),
        minutos_por_sesion: Number(form.minutos_por_sesion),
        permite_windows: form.permite_windows,
        permite_extender: form.permite_extender,
        enabled: form.enabled
      }
    }),
    onSuccess: (r) => { setAvisos(r.avisos || []); onSaved() },
    onError: (e) => onError(errorMessage(e, 'No se pudo guardar'))
  })

  return (
    <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography variant="subtitle2">{clase.nombre}</Typography>
        {/* Lo que está pasando AHORA, al lado del número que se edita. Sin esto
            hay que adivinar si 22 es mucho o poco. */}
        <Typography variant="caption" color="text.secondary">
          {clase.ocupado?.sesiones ?? 0} en uso · {clase.en_cola} esperando
        </Typography>
      </Stack>

      <Grid container spacing={2}>
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label="Sesiones" value={form.max_sesiones}
            onChange={(e) => setForm({ ...form, max_sesiones: Number(e.target.value) })} />
        </Grid>
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label="vCPU" value={form.max_vcpus}
            onChange={(e) => setForm({ ...form, max_vcpus: Number(e.target.value) })} />
        </Grid>
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label="RAM (MB)" value={form.max_memoria_mb}
            onChange={(e) => setForm({ ...form, max_memoria_mb: Number(e.target.value) })} />
        </Grid>
        <Grid size={{ xs: 6, sm: 3 }}>
          {/* 0 = sin tope, que es lo que corresponde a la clase paga: ahí el
              reloj corre contra los minutos que la persona compró. */}
          <TextField fullWidth size="small" type="number" label="Minutos por sesión"
            helperText="0 = sin tope"
            value={form.minutos_por_sesion}
            onChange={(e) => setForm({ ...form, minutos_por_sesion: Number(e.target.value) })} />
        </Grid>
      </Grid>

      <Stack direction="row" spacing={2} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
        <FormControlLabel
          control={<Switch size="small" checked={form.permite_windows}
            onChange={(e) => setForm({ ...form, permite_windows: e.target.checked })} />}
          label={<Typography variant="body2">Permite Windows</Typography>}
        />
        <FormControlLabel
          control={<Switch size="small" checked={form.permite_extender}
            onChange={(e) => setForm({ ...form, permite_extender: e.target.checked })} />}
          label={<Typography variant="body2">Se puede extender</Typography>}
        />
        <FormControlLabel
          control={<Switch size="small" checked={form.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />}
          label={<Typography variant="body2">Habilitada</Typography>}
        />
      </Stack>

      {/* Se muestra pero NO se edita. Es lo que impide que alguien acumule
          tiempo gratis terminando sesiones al minuto dos; un interruptor de
          pantalla para eso sería un agujero a un clic. */}
      <Typography variant="caption" color="text.secondary" display="block" sx={{ mt: 1 }}>
        {clase.acredita_sobrante
          ? 'Lo que sobra al terminar vuelve al saldo.'
          : 'Lo que sobra al terminar no se acredita.'}
      </Typography>

      {avisos.map((a, i) => <Alert key={i} severity="warning" sx={{ mt: 1 }}>{a}</Alert>)}

      <Button size="small" variant="contained" sx={{ mt: 1.5 }}
        disabled={guardar.isPending} onClick={() => guardar.mutate()}>
        Guardar
      </Button>
    </Box>
  )
}
