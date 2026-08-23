import { useState } from 'react'
import { Alert, Box, Button, Stack, Typography } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import AddAlarmIcon from '@mui/icons-material/AddAlarmOutlined'
import { ciberApi, type Sesion } from '../../api/ciber'
import { paymentsApi } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { NEON, TINTA, hexA, neon, textoNeon, vidrio, type ColorNeon } from '../../theme/ciber/piezas'

/**
 * Sumarle tiempo a la máquina que ya está prendida.
 *
 * ------------------------------------------------------------------------
 * ES EL MOMENTO DE VENTA, Y NO EXISTÍA
 * ------------------------------------------------------------------------
 *
 * Con una sesión en curso no había ninguna forma de cargar tiempo: la compra
 * vivía en la pantalla de elegir máquina, que sólo se ve cuando NO hay sesión.
 * O sea que la única manera de seguir era dejar que la máquina se apagara, con
 * todo lo que hubiera abierto adentro, y empezar de cero.
 *
 * Justo al revés de donde está el negocio. Alguien a quien se le está acabando
 * el tiempo en la mitad de un trámite es la persona con más motivos para pagar
 * que va a haber en todo el día, y hasta ahora la pantalla no le ofrecía nada.
 *
 * ------------------------------------------------------------------------
 * DOS COSAS DISTINTAS, Y LA PANTALLA LAS SEPARA
 * ------------------------------------------------------------------------
 *
 *   ESTIRAR   usa el saldo que ya está comprado y empuja el vencimiento de ESTA
 *             máquina. No se pierde nada de lo que haya abierto.
 *   CARGAR    va a Mercado Pago. Vuelve con saldo, y recién ahí se puede
 *             estirar.
 *
 * En la sesión gratis no se estira --- lo dice la clase, `permite_extender` ---
 * y la pantalla lo dice con todas las letras en vez de ofrecer un botón que va
 * a dar 400. Ahí cargar tiempo sirve para la máquina SIGUIENTE, y decirlo es lo
 * que evita que alguien pague creyendo que salva la sesión que tiene.
 */
export function SumarTiempo ({ sesion, minutos }: { sesion: Sesion, minutos: number }) {
  const t = useT()
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)
  const [exito, setExito] = useState<string | null>(null)

  const bloques = useQuery({ queryKey: ['ciber', 'bloques'], queryFn: ciberApi.bloques })

  const estirar = useMutation({
    mutationFn: (min: number) => ciberApi.extender(sesion.id, min),
    onSuccess: (_r, min) => {
      setError(null)
      setExito(t('ciber.more.extended', { n: min }))
      qc.invalidateQueries({ queryKey: ['ciber'] })
    },
    onError: (e) => { setExito(null); setError(errorMessage(e, t('ciber.more.extendFailed'))) }
  })

  const pagar = useMutation({
    mutationFn: (bloqueId: number) => paymentsApi.create({ bloque_id: bloqueId }),
    onSuccess: (p) => {
      if (p.init_point) window.location.href = p.init_point
      else setError(t('ciber.more.payFailed'))
    },
    onError: (e) => setError(errorMessage(e, t('ciber.more.payFailed')))
  })

  // Se estira con el saldo ENTERO y no con un número elegido: es el mismo
  // modelo que el resto: tu tiempo comprado es tu reloj. Y lo que no llegues a
  // usar vuelve al terminar, así que sumarlo todo no te compromete a gastarlo.
  const aSumar = Math.floor(minutos)
  const puedeEstirar = sesion.permite_extender !== false && aSumar > 0

  return (
    <Box sx={{ ...vidrio({ borde: 'ambar' }), p: 2.5 }}>
      <Stack direction="row" spacing={1.25} alignItems="center" sx={{ mb: 0.75 }}>
        <AddAlarmIcon sx={{ color: NEON.ambar, filter: `drop-shadow(0 0 12px ${hexA(NEON.ambar, .7)})` }} />
        <Typography sx={{ fontWeight: 800, fontSize: 16.5 }}>{t('ciber.more.title')}</Typography>
      </Stack>

      <Typography variant="body2" sx={{ color: TINTA.textoTenue, mb: 2, lineHeight: 1.55 }}>
        {sesion.permite_extender === false
          ? t('ciber.more.freeHint')
          : puedeEstirar ? t('ciber.more.extendHint') : t('ciber.more.buyHint')}
      </Typography>

      {error && <Alert severity="error" sx={{ mb: 1.5 }} onClose={() => setError(null)}>{error}</Alert>}
      {exito && <Alert severity="success" sx={{ mb: 1.5 }} onClose={() => setExito(null)}>{exito}</Alert>}

      {puedeEstirar && (
        <Button
          fullWidth
          disabled={estirar.isPending}
          onClick={() => estirar.mutate(aSumar)}
          sx={{ ...neon('verde', { relleno: true }), borderRadius: 2, py: 1.3, mb: 2 }}
        >
          {estirar.isPending ? t('ciber.more.extending') : t('ciber.more.extend', { n: aSumar })}
        </Button>
      )}

      <Typography variant="caption" sx={{ color: TINTA.textoTenue, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.05em' }}>
        {t('ciber.more.buy')}
      </Typography>
      <Stack spacing={1} sx={{ mt: 1 }}>
        {(bloques.data || []).map((b, i) => {
          const color = (['cian', 'violeta', 'ambar'] as const)[i % 3] as ColorNeon
          return (
            <Button
              key={b.id}
              disabled={pagar.isPending}
              onClick={() => pagar.mutate(b.id)}
              sx={{ ...neon(color), justifyContent: 'space-between', textTransform: 'none', borderRadius: 2, py: 1.15 }}
            >
              <Box sx={{ textAlign: 'left' }}>
                <Typography sx={{ fontWeight: 700, fontSize: 14.5, lineHeight: 1.2 }}>{b.nombre}</Typography>
                <Typography variant="caption" sx={{ color: TINTA.textoTenue }}>${b.por_hora.toLocaleString('es-AR')} la hora</Typography>
              </Box>
              <Typography sx={{ fontWeight: 900, fontSize: 16, ...textoNeon(color) }}>${b.precio}</Typography>
            </Button>
          )
        })}
      </Stack>
    </Box>
  )
}
