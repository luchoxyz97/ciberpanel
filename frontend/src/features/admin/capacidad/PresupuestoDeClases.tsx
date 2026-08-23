import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Divider, FormControlLabel, Grid2 as Grid,
  Stack, Switch, TextField, Typography
} from '@mui/material'
import { apiRequest } from '../../../api/client'
import { errorMessage } from '../../../shared/errorMessage'
import { useT } from '../../../i18n/t'
import { Trans } from '../../../i18n/Trans'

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
  gracia_minutos: number
  max_por_dia: number
  permite_extender: boolean
  acredita_sobrante: boolean
  enabled: boolean
  ocupado: { sesiones: number, vcpus: number, memoria_mb: number } | null
  en_cola: number
}

export function PresupuestoDeClases ({ onError }: { onError: (m: string) => void }) {
  const t = useT()
  const qc = useQueryClient()
  const query = useQuery({ queryKey: ['clases'], queryFn: () => apiRequest<Clase[]>('/clases') })

  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Typography variant="subtitle1">{t('admin.budget.title')}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          <Trans k="admin.budget.subtitle" c={{ b: <b /> }} />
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
  const t = useT()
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
        gracia_minutos: Number(form.gracia_minutos),
        max_por_dia: Number(form.max_por_dia),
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
          <TextField fullWidth size="small" type="number" label={t('admin.budget.sessions')} value={form.max_sesiones}
            onChange={(e) => setForm({ ...form, max_sesiones: Number(e.target.value) })} />
        </Grid>
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label={t('admin.budget.vcpus')} value={form.max_vcpus}
            onChange={(e) => setForm({ ...form, max_vcpus: Number(e.target.value) })} />
        </Grid>
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label={t('admin.budget.ramMb')} value={form.max_memoria_mb}
            onChange={(e) => setForm({ ...form, max_memoria_mb: Number(e.target.value) })} />
        </Grid>
        <Grid size={{ xs: 6, sm: 3 }}>
          {/* 0 = sin tope, que es lo que corresponde a la clase paga: ahí el
              reloj corre contra los minutos que la persona compró. */}
          <TextField fullWidth size="small" type="number" label={t('admin.budget.minutesPerSession')}
            helperText="0 = sin tope"
            value={form.minutos_por_sesion}
            onChange={(e) => setForm({ ...form, minutos_por_sesion: Number(e.target.value) })} />
        </Grid>
      </Grid>

      {/*
        CUÁNTO AGUANTA UNA MÁQUINA SIN QUE NADIE LA MIRE.

        El latido sale del ping del WebSocket de la CONSOLA, no de esta pantalla:
        leer las credenciales en el panel sin abrir la consola NO cuenta. Por eso
        el número tiene que dar para dos cosas seguidas —que la máquina arranque
        y que la persona llegue a entrar—, y Windows solo tarda dos o tres
        minutos en llegar a la pantalla de inicio.

        Eran tres minutos fijos en el código y se llevó puestas cuatro sesiones
        reales, tres de ellas de Windows, marcadas como «abandonada» sin que
        nadie hiciera nada mal.
      */}
      <Grid container spacing={2} sx={{ mt: 0 }}>
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label={t('admin.budget.graceMinutes')}
            helperText={t('admin.budget.graceHint')}
            value={form.gracia_minutos}
            onChange={(e) => setForm({ ...form, gracia_minutos: Number(e.target.value) })} />
        </Grid>

        {/*
          CUÁNTAS VECES POR DÍA PUEDE LA MISMA CUENTA.

          Es el freno que le faltaba a la sesión gratis. Lo único que se pedía
          era no tener otra viva, así que terminar una y pedir la siguiente
          daba una máquina gratis indefinidamente —y ya estaba pasando, con
          cuentas de seis y cinco sesiones en el historial—. Nadie paga por la
          misma computadora que ya tiene sin pagar.

          La ventana son 24 horas móviles y no el día del calendario: «dos por
          día» contra el reloj de pared se saltea con dos a las once de la noche
          y dos a las doce y cinco.

          0 = sin límite, que es lo que corresponde a la paga: ahí el freno lo
          puso el cliente cuando compró el tiempo.
        */}
        <Grid size={{ xs: 6, sm: 3 }}>
          <TextField fullWidth size="small" type="number" label={t('admin.budget.perDay')}
            helperText={t('admin.budget.perDayHint')}
            value={form.max_por_dia}
            onChange={(e) => setForm({ ...form, max_por_dia: Number(e.target.value) })} />
        </Grid>
      </Grid>

      {/*
        ACÁ NO VA EL TAMAÑO DE CADA MÁQUINA, Y ESTUVO UN RATO.

        Son dos preguntas que se parecen y no son la misma: arriba está cuánto
        hierro le toca a la clase EN TOTAL, y cuánto lleva CADA sesión se decide
        por plantilla —un Windows 11 con 2 GB no arranca, un XFCE sobre Debian
        con 8 GB es hierro regalado—. Durante un rato se pudo editar en los dos
        lados, y eran los mismos tres números en dos pantallas: un lugar donde
        mirar y otro donde equivocarse.

        Quedó uno solo, y es Plantillas. Esta línea está para que quien busque
        los núcleos acá sepa adónde ir, en vez de concluir que no se puede.
      */}
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1.5 }}>
        {t('admin.budget.sizeElsewhere')}
      </Typography>

      <Stack direction="row" spacing={2} flexWrap="wrap" useFlexGap sx={{ mt: 1 }}>
        {/* No hay interruptor de Windows acá, y no es un olvido: la compuerta
            es la IMAGEN, no la clase. Cada plantilla dice en qué clase se
            ofrece con `en_gratis` / `en_paga`, que es lo que reemplazó a
            `clases_de_servicio.permite_windows` y a `users.windows_habilitado`
            — tres lugares para la misma pregunta. Se administra en Plantillas. */}
        <FormControlLabel
          control={<Switch size="small" checked={form.permite_extender}
            onChange={(e) => setForm({ ...form, permite_extender: e.target.checked })} />}
          label={<Typography variant="body2">{t('admin.budget.canExtend')}</Typography>}
        />
        <FormControlLabel
          control={<Switch size="small" checked={form.enabled}
            onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />}
          label={<Typography variant="body2">{t('admin.budget.enabled')}</Typography>}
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
