import { useEffect, useState } from 'react'
import { Box, Button, Card, CardContent, Chip, CircularProgress, LinearProgress, Stack, Typography, Alert } from '@mui/material'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ciberApi, type Sesion } from '../../api/ciber'
import { openConsoleWindow } from '../vms/consoleWindow'
import { errorMessage } from '../../shared/errorMessage'
import { Credenciales } from './Credenciales'
import { SumarTiempo } from './SumarTiempo'
import { EnLaCola } from './EnLaCola'
import { ElegirYPrender } from './ElegirYPrender'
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

  // La clase la elige el cliente en la pantalla y viaja tal cual. Antes se
  // deducía acá --- «si tiene minutos es paga» ---, y esa línea escondida era la
  // que mezclaba las dos lógicas: la pantalla ofrecía elegir un plan y después
  // se pedía otro.
  const pedir = useMutation({
    mutationFn: (eleccion: { clase: 'gratis' | 'paga', templateId?: number }) =>
      ciberApi.pedir({ clase: eleccion.clase, template_id: eleccion.templateId }),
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
    // El ancho depende del momento: la SELECCIÓN son tres columnas y a 560 px
    // quedan una encima de otra en un escritorio; mientras se usa la máquina es
    // un reloj y dos botones, y ahí 560 es lo que evita que el botón quede
    // perdido en el medio de la nada.
    <Box sx={{ maxWidth: sesion ? 560 : 1080, mx: 'auto' }}>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {!sesion && (
        <ElegirYPrender
          minutos={estado.data?.minutos || 0}
          minutosGratis={estado.data?.minutos_gratis ?? 0}
          gratisHabilitada={estado.data?.gratis_habilitada !== false}
          cupoGratis={estado.data?.cupo_gratis ?? null}
          imagenes={estado.data?.imagenes || []}
          pidiendo={pedir.isPending}
          onPedir={(clase, id) => pedir.mutate({ clase, templateId: id })}
        />
      )}

      {sesion && (sesion.estado === 'en_cola' || sesion.estado === 'preparando') && (
        <EnLaCola sesion={sesion} />
      )}

      {sesion && sesion.estado === 'activa' && (
        <Usando
          sesion={sesion}
          saldo={estado.data?.minutos ?? 0}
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
 * El tercer momento: usando la máquina.
 *
 * El reloj corre en el navegador a partir de los segundos que mandó el servidor
 * y no de la fecha de vencimiento: restar fechas acá depende de que el reloj del
 * teléfono esté bien puesto, y a menudo no lo está.
 */
function Usando ({ sesion, saldo, terminando, onTerminar }: {
  // `saldo` es el tiempo COMPRADO que le queda en el banco. No confundir con el
  // `minutos` de más abajo, que son los del reloj de esta sesión.
  sesion: Sesion, saldo: number, terminando: boolean, onTerminar: () => void
}) {
  const t = useT()
  const qc = useQueryClient()
  const energia = useMutation({
    mutationFn: (accion: 'encender' | 'reiniciar' | 'apagar') => ciberApi.energia(sesion.id, accion),
    // Se relee el estado en vez de asumirlo: `encender` sobre una máquina que
    // ya estaba corriendo no cambia nada, y apagar tarda lo que tarde el
    // huésped en atender la señal.
    onSettled: () => qc.invalidateQueries({ queryKey: ['ciber', 'mia'] })
  })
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

      {/*
        LA MAQUINA APAGADA NO ES UNA SESION TERMINADA, Y HAY QUE DECIRLO.

        Alguien puede apagarla desde adentro sin querer --- el botón de apagar de
        XFCE, el menú de inicio de Windows ---. Antes eso dejaba el reloj
        corriendo y una consola en negro que no explicaba nada, y la única salida
        era terminar la sesión y perder el tiempo que quedaba. Ahora se ve el
        estado y se puede prenderla de vuelta.

        `encendida === false` y no `!encendida`: cuando el servidor no pudo
        averiguarlo manda `null`, y ahí no hay que inventar que está apagada.
      */}
      {sesion.encendida === false && (
        <Alert severity="warning" sx={{ borderRadius: 2 }}>
          {t('ciber.using.poweredOff')}
        </Alert>
      )}

      <Button
        size="large"
        disabled={energia.isPending}
        sx={{ ...neon('cian', { relleno: true }), py: 1.7, fontSize: 17, borderRadius: 3 }}
        onClick={() => {
          if (sesion.encendida === false) energia.mutate('encender')
          else openConsoleWindow(sesion.vm_id!, 'console')
        }}
      >
        {sesion.encendida === false ? t('ciber.using.powerOn') : t('ciber.using.openScreen')}
      </Button>

      {/* Reiniciar y apagar, chicos y al costado: son la salida de un cuelgue,
          no algo que se use seguido. Apagar NO para el reloj --- el tiempo se
          cobra por tener la máquina reservada, no por tenerla encendida --- y
          el texto lo dice, porque es la única forma de que no sorprenda. */}
      {sesion.encendida !== false && (
        <Stack direction="row" spacing={1} justifyContent="center">
          <Button size="small" disabled={energia.isPending}
            sx={{ ...neon('violeta'), borderRadius: 2 }}
            onClick={() => energia.mutate('reiniciar')}>
            {t('ciber.using.restart')}
          </Button>
          <Button size="small" disabled={energia.isPending}
            sx={{ ...neon('violeta'), borderRadius: 2 }}
            onClick={() => energia.mutate('apagar')}>
            {t('ciber.using.powerOff')}
          </Button>
        </Stack>
      )}
      <Typography variant="caption" sx={{ color: TINTA.textoTenue, textAlign: 'center', mt: -1 }}>
        {t('ciber.using.powerHint')}
      </Typography>

      <Credenciales sesion={sesion} />

      {/* Sumarle tiempo a ESTA máquina. Va acá arriba del aviso de cerrar y del
          botón de terminar a propósito: es lo que hay que ofrecerle a alguien a
          quien se le está acabando el tiempo, antes que la salida. */}
      <SumarTiempo sesion={sesion} minutos={saldo} />

      {/* El aviso que evita la única sorpresa del modelo. Va ANTES del botón y
          no en un tooltip: cerrar la pestaña sin terminar deja el reloj
          corriendo, y descubrirlo después es descubrirlo tarde. */}
      <Alert severity="info" sx={{ borderRadius: 2 }}>
        {/* Dos textos y no uno: «terminá para guardarte los minutos» es cierto
            en la paga y falso en la gratis, donde el tiempo se reinicia. */}
        <Trans
          k={sesion.devuelve_sobrante === false ? 'ciber.using.closeWarningFree' : 'ciber.using.closeWarning'}
          c={{ b: <b /> }}
        />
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

