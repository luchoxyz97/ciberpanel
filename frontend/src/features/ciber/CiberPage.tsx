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
import { useAuthStore } from '../../auth/store'
import { Link as RouterLink } from 'react-router-dom'
import { Link } from '@mui/material'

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
    onError: (e) => setError(errorMessage(e, 'No se pudo pedir la máquina'))
  })

  const terminar = useMutation({
    mutationFn: (id: number) => ciberApi.terminar(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ciber'] }),
    onError: (e) => setError(errorMessage(e, 'No se pudo terminar la sesión'))
  })

  if (estado.isLoading) {
    return <Centrado><CircularProgress /></Centrado>
  }

  const sesion = estado.data?.sesion || null

  return (
    <Box sx={{ maxWidth: 560, mx: 'auto', p: { xs: 2, sm: 3 }, pb: 6 }}>
      {/* El camino de vuelta al panel, y SOLO para quien administra.
          Esta pantalla no tiene barra ni menú a propósito, así que sin esto
          quien entra acá desde el panel queda encerrado y tiene que escribir la
          URL a mano. Va arriba, chiquito y discreto: para un cliente no existe,
          y para un administrador alcanza con que esté. */}
      <VolverAlPanel />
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
  return (
    <Stack spacing={3} sx={{ mt: { xs: 4, sm: 8 }, textAlign: 'center' }}>
      <Box>
        <ComputerIcon sx={{ fontSize: 64, color: 'primary.main' }} />
        <Typography variant="h5" sx={{ mt: 1, fontWeight: 600 }}>Una compu, ahora</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {/* El número sale del servidor, que lo lee de la clase. Estaba escrito
              acá y mentía en cuanto alguien cambiaba el tope en «Topes». */}
          {minutos > 0
            ? `Tenés ${minutos} minutos.`
            : gratisHabilitada && minutosGratis > 0
              ? `Los primeros ${minutosGratis} minutos son gratis.`
              : 'Cargá tiempo para empezar.'}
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
        sx={{ py: 2, fontSize: 18, borderRadius: 3 }}
      >
        {pidiendo ? 'Preparando…' : 'Prendela'}
      </Button>

      {imagenes.slice(1).map((img) => (
        <Button key={img.id} variant="outlined" disabled={pidiendo}
          onClick={() => onPedir(img.id)} sx={{ borderRadius: 3 }}>
          Prender una con {img.nombre}
        </Button>
      ))}

      {imagenes.length === 0 && (
        <Alert severity="info">
          Todavía no hay ninguna compu disponible. Probá en un rato.
        </Alert>
      )}

      <ComprarTiempo minutos={minutos} />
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
      <Card variant="outlined" sx={{ borderRadius: 3 }}>
        <CardContent>
          <Stack direction="row" alignItems="center" justifyContent="space-between">
            <Box>
              <Typography variant="caption" color="text.secondary">Te queda</Typography>
              <Typography variant="h4" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600 }}>
                {minutos}:{String(segundos).padStart(2, '0')}
              </Typography>
            </Box>
            <Chip label={sesion.familia === 'windows' ? 'Windows' : 'Linux'} size="small" variant="outlined" />
          </Stack>
        </CardContent>
      </Card>

      {/* El momento de venta del ciber, y por eso el aviso aparece a los dos
          minutos y no a los diez segundos: el que está en la mitad de un trámite
          tiene que tener tiempo de decidir, no de correr. */}
      {porVencer && (
        <Alert severity="warning">
          Se te está por acabar el tiempo. Si no cargás más, la máquina se apaga y
          se pierde lo que tengas abierto.
        </Alert>
      )}

      <Button
        size="large" variant="contained" sx={{ py: 1.5, borderRadius: 3 }}
        onClick={() => openConsoleWindow(sesion.vm_id!, 'console')}
      >
        Abrir la pantalla
      </Button>

      <Credenciales sesion={sesion} />

      {/* El aviso que evita la única sorpresa del modelo. Va ANTES del botón y
          no en un tooltip: cerrar la pestaña sin terminar deja el reloj
          corriendo, y descubrirlo después es descubrirlo tarde. */}
      <Alert severity="info" sx={{ borderRadius: 2 }}>
        Si cerrás sin terminar, la máquina te espera pero el reloj sigue
        corriendo. <b>Terminá la sesión</b> para guardarte los minutos que te sobren.
      </Alert>

      <Button
        variant="outlined" color="warning" disabled={terminando}
        onClick={onTerminar} sx={{ borderRadius: 3 }}
      >
        {terminando ? 'Terminando…' : 'Terminar la sesión'}
      </Button>
      {terminando && <LinearProgress />}
    </Stack>
  )
}

function VolverAlPanel () {
  // Se pregunta por el PERMISO y no por el nombre del rol: es lo que hace que un
  // rol nuevo funcione sin tocar esta línea. Mismo criterio que el destino del
  // login.
  const hasPermission = useAuthStore((s) => s.hasPermission)
  if (!hasPermission('vms.read.all')) return null
  return (
    <Box sx={{ mb: 2 }}>
      <Link component={RouterLink} to="/" variant="body2" underline="hover">← Volver al panel</Link>
    </Box>
  )
}
