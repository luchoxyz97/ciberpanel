import { useState } from 'react'
import { Alert, Box, Button, Card, CardContent, Stack, Typography } from '@mui/material'
import { useMutation, useQuery } from '@tanstack/react-query'
import { ciberApi } from '../../api/ciber'
import { paymentsApi } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { TINTA, neon, textoNeon, vidrio } from '../../theme/ciber/piezas'
import { useT } from '../../i18n/t'

/**
 * Comprar tiempo.
 *
 * ------------------------------------------------------------------------
 * SE VENDE EN BLOQUES Y NO POR MINUTO
 * ------------------------------------------------------------------------
 *
 * Un precio por minuto queda tan chico que confunde, y hace que la persona mire
 * el reloj en vez de trabajar. Los bloques resuelven las dos cosas: el número es
 * legible y la decisión se toma una vez.
 *
 * El precio por minuto SÍ se muestra, chiquito y debajo: es lo que hace visible
 * que el bloque grande conviene. Sin eso, tres horas al lado de una hora parecen
 * simplemente «más caro».
 *
 * Lo que se compra son minutos que quedan en el banco, no una suscripción: si
 * terminás la sesión antes, lo que sobra sigue ahí.
 */
export function ComprarTiempo ({ minutos }: { minutos: number }) {
  const t = useT()
  const [error, setError] = useState<string | null>(null)

  const bloques = useQuery({ queryKey: ['ciber', 'bloques'], queryFn: ciberApi.bloques })

  const comprar = useMutation({
    mutationFn: (bloqueId: number) => paymentsApi.create({ bloque_id: bloqueId }),
    onSuccess: (p) => {
      // Se va al checkout de la pasarela. `location.href` y no una ventana
      // nueva: en un teléfono una ventana nueva es una pestaña que la persona
      // pierde de vista, y volver del pago tiene que devolverla acá.
      if (p.init_point) window.location.href = p.init_point
      else setError('No se pudo abrir el pago')
    },
    onError: (e) => setError(errorMessage(e, 'No se pudo iniciar el pago'))
  })

  const lista = bloques.data || []
  if (!lista.length) return null

  return (
    <Card sx={{ ...vidrio(), borderRadius: 3, textAlign: 'left' }}>
      <CardContent>
        <Typography variant="subtitle2" sx={{ fontWeight: 800 }}>
          {minutos > 0 ? t('ciber.buy.more') : t('ciber.buy.first')}
        </Typography>
        <Typography variant="caption" sx={{ color: TINTA.textoTenue }}>
          {t('ciber.buy.hint')}
        </Typography>

        {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError(null)}>{error}</Alert>}

        <Stack spacing={1} sx={{ mt: 2 }}>
          {/* Un color por bloque, y el mismo orden que en la portada: quien
              vio los precios afuera reconoce acá el que había elegido. */}
          {lista.map((b, i) => {
            const color = (['cian', 'violeta', 'ambar'] as const)[i % 3]
            return (
              <Button
                key={b.id}
                disabled={comprar.isPending}
                onClick={() => comprar.mutate(b.id)}
                sx={{ ...neon(color), justifyContent: 'space-between', textTransform: 'none', borderRadius: 2, py: 1.4 }}
              >
                <Box sx={{ textAlign: 'left' }}>
                  <Typography variant="body1" sx={{ fontWeight: 700 }}>{b.nombre}</Typography>
                  <Typography variant="caption" sx={{ color: TINTA.textoTenue }}>
                    ${b.por_minuto} por minuto
                  </Typography>
                </Box>
                <Typography variant="h6" sx={{ fontWeight: 900, ...textoNeon(color) }}>${b.precio}</Typography>
              </Button>
            )
          })}
        </Stack>
      </CardContent>
    </Card>
  )
}
