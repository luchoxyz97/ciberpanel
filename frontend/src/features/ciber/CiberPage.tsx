import { useEffect, useState } from 'react'
import { Box, Button, Card, CardContent, Chip, CircularProgress, LinearProgress, Stack, Typography, Alert } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import ComputerIcon from '@mui/icons-material/ComputerOutlined'
import { ciberApi, type Sesion } from '../../api/ciber'
import { openConsoleWindow } from '../vms/consoleWindow'
import { errorMessage } from '../../shared/errorMessage'
import { Credenciales } from './Credenciales'
import { EnLaCola } from './EnLaCola'
import { ComprarTiempo } from './ComprarTiempo'
import { CanjearCodigo } from './CanjearCodigo'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'
import { NEON, TINTA, hexA, neon, textoNeon, vidrio } from '../../theme/ciber/piezas'

/**
 * La pantalla del cliente. UNA sola, con tres estados.
 *
 * No hay navegación, no hay pestañas y no hay formulario de alta. El cliente del
 * ciber no sabe lo que es una VM ni tiene por qué saberlo: quiere una
 * computadora por un rato. Todo lo que le recuerde que abajo hay un hipervisor
 * es un error, y por eso acá no aparecen las palabras «VM», «instancia»,
 * «plantilla» ni «aprovisionar».
 *
 * Los tres estados son los tres momentos que decide el negocio:
 *
 *   SIN SESIÓN   un botón grande y nada más. Cero fricción.
 *   ESPERANDO    la barra con «3 de 11» y un tiempo que no miente.
 *   USANDO       el reloj, las credenciales y el botón de terminar.
 *
 * La consulta se repite sola cada pocos segundos y no por WebSocket: es un
 * objeto chico, la pantalla vive minutos y no horas, y un socket más sería otra
 * cosa que puede quedar colgada. `refetchInterval` cambia con el estado —
 * esperando en la cola importa más la frescura que estando adentro de la
 * máquina, donde el dato casi no se mueve.
 */
export function CiberPage () {
  const t = useT()
  const qc = useQueryClient()
  const [error, setError] = useState<string | null>(null)

  const estado = useQuery({
    queryKey: ['ciber', 'mia'],
    queryFn: ciberApi.mia,
    refetchInterval: (q) => {
      const s = q.state.data?.sesion
      if (!s) return 15_000
      return s.estado === 'en_cola' || s.estado === 'preparando' ? 4_000 : 20_000
    }
  })

  const pedir = useMutation({
    mutationFn: (templateId?: number) =>
      ciberApi.pedir({
        clase: (estado.data?.minutos || 0) > 0 ? 'paga' : 'gratis',
        template_id: templateId
      }),
    onSuccess: () => { setError(null); qc.invalidateQueries({ queryKey: ['ciber'] }) },
    onError: (e) => setError(errorMessage(e, t('ciber.home.askFailed')))
  })

  const terminar = useMutation({
    mutationFn: (id: number) => ciberApi.terminar(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ciber'] }),
    onError: (e) => setError(errorMessage(e, t('ciber.home.endFailed')))
  })

  if (estado.isLoading) {
    return <Centrado><CircularProgress /></Centrado>
  }

  const sesion = estado.data?.sesion || null

  return (
    // La barra y el ancho de página los pone `MarcoDelCliente`, en App.tsx. Acá
    // sólo se estrecha: esta pantalla es un botón grande y un reloj, y a 900 px
    // el botón queda perdido en el medio de la nada.
    <Box sx={{ maxWidth: 560, mx: 'auto' }}>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {!sesion && (
        <SinSesion
          minutos={estado.data?.minutos || 0}
          minutosGratis={estado.data?.minutos_gratis ?? 0}
          gratisHabilitada={estado.data?.gratis_habilitada !== false}
          imagenes={estado.data?.imagenes || []}
          pidiendo={pedir.isPending}
          onPedir={(id) => pedir.mutate(id)}
        />
      )}

      {sesion && (sesion.estado === 'en_cola' || sesion.estado === 'preparando') && (
        <EnLaCola sesion={sesion} />
      )}

      {sesion && sesion.estado === 'activa' && (
        <Usando
          sesion={sesion}
          terminando={terminar.isPending}
          onTerminar={() => terminar.mutate(sesion.id)}
        />
      )}
    </Box>
  )
}

function Centrado ({ children }: { children: React.ReactNode }) {
  return <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '60vh' }}>{children}</Box>
}

/**
 * El primer momento: un botón y nada más.
 *
 * Deliberadamente pobre. Cualquier cosa que se agregue acá —elegir tamaño,
 * elegir sistema, leer condiciones— es una oportunidad más de que alguien se
 * vaya antes de haber visto el producto.
 */
function SinSesion ({ minutos, minutosGratis, gratisHabilitada, imagenes, pidiendo, onPedir }: {
  minutos: number, minutosGratis: number, gratisHabilitada: boolean,
  imagenes: Array<{ id: number, nombre: string, familia: string }>,
  pidiendo: boolean, onPedir: (id?: number) => void
}) {
  const t = useT()
  return (
    <Stack spacing={3} sx={{ mt: { xs: 4, sm: 8 }, textAlign: 'center' }}>
      <Box>
        <ComputerIcon sx={{ fontSize: 72, color: NEON.cian, filter: `drop-shadow(0 0 22px ${hexA(NEON.cian, .55)})` }} />
        <Typography variant="h5" sx={{ mt: 1, fontWeight: 800, letterSpacing: '-.02em' }}>{t('ciber.home.title')}</Typography>
        <Typography variant="body2" sx={{ mt: 1, color: TINTA.textoTenue }}>
          {/* El número sale del servidor, que lo lee de la clase. Estaba escrito
              acá y mentía en cuanto alguien cambiaba el tope en «Topes». */}
          {minutos > 0
            ? t('ciber.home.youHave', { n: minutos })
            : gratisHabilitada && minutosGratis > 0
              ? t('ciber.home.freeFirst', { n: minutosGratis })
              : t('ciber.home.loadTime')}
        </Typography>
      </Box>

      {/* Con UNA imagen disponible no hay nada que elegir: un botón y listo, que
          es el camino del 99% de la gente. Con varias, se listan — pero la
          primera sigue siendo un botón grande, porque elegir es opcional y
          quedarse mirando una lista no lo es.

          Cuáles aparecen no lo decide esta pantalla: el servidor manda las que
          la clase de este usuario tiene habilitadas, según las marcas de cada
          imagen. Ofrecer una que después va a dar 403 es un botón que sólo
          sirve para frustrar. */}
      <Button
        size="large" variant="contained"
        disabled={pidiendo || imagenes.length === 0 ||
          (minutos <= 0 && !(gratisHabilitada && minutosGratis > 0))}
        onClick={() => onPedir(imagenes[0]?.id)}
        sx={{
          ...neon('cian', { relleno: true }),
          py: 2.2,
          fontSize: 19,
          borderRadius: 3,
          // Un botón deshabilitado con el degradé encima parece que anda. El
          // `&.Mui-disabled` lo apaga entero: sin color, sin borde y sin
          // resplandor, que es lo que hace evidente que no hay nada que apretar.
          '&.Mui-disabled': {
            background: hexA(NEON.cian, 0.08),
            color: TINTA.textoTenue,
            border: `1px solid ${TINTA.borde}`,
            boxShadow: 'none'
          }
        }}
      >
        {pidiendo ? t('ciber.home.preparing') : t('ciber.home.turnOn')}
      </Button>

      {imagenes.slice(1).map((img) => (
        <Button key={img.id} disabled={pidiendo}
          onClick={() => onPedir(img.id)} sx={{ ...neon('violeta'), borderRadius: 3, py: 1.2 }}>
          {t('ciber.home.turnOnWith', { name: img.nombre })}
        </Button>
      ))}

      {imagenes.length === 0 && (
        <Alert severity="info">
          {t('ciber.home.noImages')}
        </Alert>
      )}

      <ComprarTiempo minutos={minutos} />

      {/* El canje va DEBAJO de comprar y plegado: quien tiene un código lo está
          buscando, y quien no lo tiene no debería tener que leerlo. */}
      <CanjearCodigo />
    </Stack>
  )
}

/**
 * El tercer momento: usando la máquina.
 *
 * El reloj corre en el navegador a partir de los segundos que mandó el servidor
 * y no de la fecha de vencimiento: restar fechas acá depende de que el reloj del
 * teléfono esté bien puesto, y a menudo no lo está.
 */
function Usando ({ sesion, terminando, onTerminar }: {
  sesion: Sesion, terminando: boolean, onTerminar: () => void
}) {
  const t = useT()
  const [restan, setRestan] = useState(sesion.segundos_restantes || 0)

  useEffect(() => { setRestan(sesion.segundos_restantes || 0) }, [sesion.segundos_restantes])
  useEffect(() => {
    const t = setInterval(() => setRestan((s) => Math.max(0, s - 1)), 1000)
    return () => clearInterval(t)
  }, [])

  const minutos = Math.floor(restan / 60)
  const segundos = restan % 60
  const porVencer = restan > 0 && restan <= 120

  return (
    <Stack spacing={2} sx={{ mt: 2 }}>
      {/* El reloj cambia de color cuando se está por acabar, y no sólo aparece
          un cartel: el cartel se lee una vez y el número se mira todo el tiempo.
          Es el mismo dato en el lugar donde ya está puesta la vista. */}
      <Card sx={{ ...vidrio({ borde: porVencer ? 'ambar' : undefined }), borderRadius: 3 }}>
        <CardContent>
          <Stack direction="row" alignItems="center" justifyContent="space-between">
            <Box>
              <Typography variant="caption" sx={{ color: TINTA.textoTenue }}>{t('ciber.using.left')}</Typography>
              <Typography
                variant="h3"
                sx={{
                  fontVariantNumeric: 'tabular-nums',
                  fontWeight: 900,
                  letterSpacing: '-.03em',
                  ...textoNeon(porVencer ? 'ambar' : 'cian'),
                  animation: porVencer ? 'ciberPulso 1.6s ease-in-out infinite' : 'none'
                }}
              >
                {minutos}:{String(segundos).padStart(2, '0')}
              </Typography>
            </Box>
            <Chip
              label={sesion.familia === 'windows' ? 'Windows' : 'Linux'}
              size="small"
              sx={{ color: TINTA.texto, border: `1px solid ${TINTA.borde}`, background: hexA(NEON.cian, .06) }}
            />
          </Stack>
        </CardContent>
      </Card>

      {/* El momento de venta del ciber, y por eso el aviso aparece a los dos
          minutos y no a los diez segundos: el que está en la mitad de un trámite
          tiene que tener tiempo de decidir, no de correr. */}
      {porVencer && (
        <Alert severity="warning">
          {t('ciber.using.aboutToEnd')}
        </Alert>
      )}

      <Button
        size="large"
        sx={{ ...neon('cian', { relleno: true }), py: 1.7, fontSize: 17, borderRadius: 3 }}
        onClick={() => openConsoleWindow(sesion.vm_id!, 'console')}
      >
        {t('ciber.using.openScreen')}
      </Button>

      <Credenciales sesion={sesion} />

      {/* El aviso que evita la única sorpresa del modelo. Va ANTES del botón y
          no en un tooltip: cerrar la pestaña sin terminar deja el reloj
          corriendo, y descubrirlo después es descubrirlo tarde. */}
      <Alert severity="info" sx={{ borderRadius: 2 }}>
        <Trans k="ciber.using.closeWarning" c={{ b: <b /> }} />
      </Alert>

      <Button
        disabled={terminando}
        onClick={onTerminar} sx={{ ...neon('ambar'), borderRadius: 3, py: 1.2 }}
      >
        {terminando ? t('ciber.using.ending') : t('ciber.using.end')}
      </Button>
      {terminando && <LinearProgress />}
    </Stack>
  )
}

