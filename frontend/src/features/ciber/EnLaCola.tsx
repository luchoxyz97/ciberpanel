import { Box, Card, CardContent, LinearProgress, Stack, Typography } from '@mui/material'
import type { Sesion } from '../../api/ciber'
import { NEON, hexA, vidrio } from '../../theme/ciber/piezas'
import { useT } from '../../i18n/t'

/**
 * El segundo momento: esperando.
 *
 * Es la pantalla que más decide del ciber después de la consola, porque es donde
 * alguien decide si se queda o se va. Dos reglas la gobiernan:
 *
 *   LA BARRA MÁS EL NÚMERO. La barra da la sensación de avance que un número
 *   solo no da; el «3 de 11» hace legible el tamaño de la espera. Una sola de
 *   las dos deja a la otra mitad de la pregunta sin contestar.
 *
 *   EL TIEMPO ES REAL O NO SE MUESTRA. El servidor calcula la espera con los
 *   vencimientos reales de las sesiones activas. Cuando no puede — no hay
 *   vencimientos conocidos — manda `null` y acá se dice «en breve». La primera
 *   vez que el cartel diga «faltan 2 minutos» y pasen diez, nadie vuelve a
 *   creerle a ningún cartel de este panel.
 */
export function EnLaCola ({ sesion }: { sesion: Sesion }) {
  const t = useT()
  const cola = sesion.cola
  const preparando = sesion.estado === 'preparando'

  // 1 de 11 es casi el final; 11 de 11 es el principio. La barra avanza a
  // medida que la posición baja, que es como la lee cualquiera.
  const progreso = cola && cola.de > 0
    ? Math.max(4, ((cola.de - cola.posicion + 1) / cola.de) * 100)
    : 100

  return (
    <Stack spacing={2} sx={{ mt: { xs: 4, sm: 8 } }}>
      <Card sx={{ ...vidrio({ borde: 'violeta' }), borderRadius: 3 }}>
        <CardContent>
          <Typography variant="h6" sx={{ fontWeight: 800 }}>
            {preparando ? t('ciber.queue.preparing') : t('ciber.queue.inLine')}
          </Typography>

          {!preparando && cola && (
            <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
              Sos el <b>{cola.posicion}</b> de {cola.de}
            </Typography>
          )}

          <Box sx={{ mt: 2 }}>
            <LinearProgress
              variant={preparando ? 'indeterminate' : 'determinate'}
              value={progreso}
              sx={{
                height: 10,
                borderRadius: 5,
                background: hexA(NEON.violeta, 0.12),
                '& .MuiLinearProgress-bar': {
                  borderRadius: 5,
                  background: `linear-gradient(90deg, ${NEON.violeta}, ${NEON.cian})`,
                  boxShadow: `0 0 18px -4px ${hexA(NEON.cian, .9)}`
                }
              }}
            />
          </Box>

          <Typography variant="body2" sx={{ mt: 2 }}>
            {preparando
              ? t('ciber.queue.yourTurn')
              : textoDeEspera(cola?.segundos_estimados ?? null)}
          </Typography>
        </CardContent>
      </Card>

      <Typography variant="caption" color="text.secondary" sx={{ textAlign: 'center' }}>
        {t('ciber.queue.canClose')}
      </Typography>
    </Stack>
  )
}

/**
 * Cómo se dice un tiempo de espera.
 *
 * Redondeado hacia ARRIBA y en minutos enteros: «faltan 2 minutos» y llegar en
 * uno y medio es una buena sorpresa; al revés es una promesa incumplida. Y
 * abajo del minuto se dice «un momento» en vez de contar segundos, que sólo
 * invita a mirar el reloj.
 */
function textoDeEspera (segundos: number | null) {
  if (segundos === null) return 'En breve te toca.'
  if (segundos < 60) return 'Un momento y te toca.'
  const min = Math.ceil(segundos / 60)
  return `Faltan unos ${min} minuto${min === 1 ? '' : 's'}.`
}
