import { useEffect, useState } from 'react'
import { Alert, Box, Button, Stack, Typography } from '@mui/material'
import { useMutation, useQuery } from '@tanstack/react-query'
import CardGiftcardIcon from '@mui/icons-material/CardGiftcardOutlined'
import ScheduleIcon from '@mui/icons-material/ScheduleOutlined'
import HourglassIcon from '@mui/icons-material/HourglassBottomOutlined'
import TimerIcon from '@mui/icons-material/TimerOutlined'
import WalletIcon from '@mui/icons-material/AccountBalanceWalletOutlined'
import ComputerIcon from '@mui/icons-material/ComputerOutlined'
import { ciberApi, type CupoDelDia } from '../../api/ciber'
import { paymentsApi } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { CanjearCodigo } from './CanjearCodigo'
import { LogoDeSistema } from './logos'
import { NEON, TINTA, hexA, neon, textoNeon, vidrio, type ColorNeon } from '../../theme/ciber/piezas'

/**
 * Elegir sistema, elegir tiempo, y prender.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ TODO EN UNA PANTALLA
 * ------------------------------------------------------------------------
 *
 * Antes esto era un botón grande («Prendela») y, más abajo, dos bloques sueltos
 * para comprar tiempo y para canjear un código. Funcionaba, pero le escondía al
 * cliente las dos preguntas que de verdad se hace antes de decidir: **qué
 * sistema me toca** y **cuánto me sale**. Para verlas había que bajar, y el que
 * baja ya dudó.
 *
 * Ahora las tres decisiones están a la vista al mismo tiempo, numeradas, y el
 * total se actualiza mientras se elige. Es la forma de una caja, no la de un
 * formulario: se ve lo que se lleva y lo que cuesta antes de apretar nada.
 *
 * ------------------------------------------------------------------------
 * DOS CAMINOS QUE TERMINAN EN EL MISMO BOTÓN
 * ------------------------------------------------------------------------
 *
 *   gratis o con saldo   se pide la máquina y listo (`POST /sesiones`).
 *   un paquete pago      se va a Mercado Pago (`POST /payments`), se vuelve con
 *                        el saldo cargado y ahí se prende.
 *
 * El botón es UNO SOLO y cambia de texto según lo elegido. Dos botones —«pagar»
 * y «prender»— obligarían a entender la diferencia antes de haber empezado, y
 * esa diferencia es un detalle nuestro, no del cliente.
 *
 * El sistema elegido sobrevive al viaje a la pasarela: se guarda en
 * `sessionStorage` antes de irse. Volver del pago y encontrar la elección
 * deshecha es tener que decidir dos veces lo mismo.
 */

/** Dónde se recuerda el sistema elegido mientras se va y se vuelve del pago. */
const ELEGIDO = 'cibercp.sistema-elegido'

/** Los colores de los planes, en orden. Del más barato al más caro. */
const COLORES_DE_PLAN: ColorNeon[] = ['cian', 'violeta', 'ambar', 'magenta']

/**
 * «19:40», o «mañana 08:15» si cae en otro día.
 *
 * El servidor manda un instante ISO; en un cartel eso obliga al cliente a hacer
 * la cuenta. Y si el horario cae al otro día hay que decirlo: «08:15» leído a
 * las nueve de la noche parece un momento que ya pasó.
 */
export function horaDeVuelta (iso: string | null): string {
  if (!iso) return ''
  const cuando = new Date(iso)
  if (Number.isNaN(cuando.getTime())) return ''
  const hora = cuando.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
  const hoy = new Date()
  const mismoDia = cuando.getDate() === hoy.getDate() && cuando.getMonth() === hoy.getMonth()
  return mismoDia ? hora : `mañana ${hora}`
}

export function ElegirYPrender ({ minutos, minutosGratis, gratisHabilitada, cupoGratis, imagenes, pidiendo, onPedir }: {
  minutos: number
  minutosGratis: number
  gratisHabilitada: boolean
  cupoGratis: CupoDelDia | null
  imagenes: Array<{
    id: number, nombre: string, familia: string, logo?: string | null,
    en_gratis: boolean, en_paga: boolean,
    tamanio_gratis: { vcpus: number, memoria_mb: number, disco_gb: number },
    tamanio_paga: { vcpus: number, memoria_mb: number, disco_gb: number }
  }>
  pidiendo: boolean
  onPedir: (clase: 'gratis' | 'paga', templateId?: number) => void
}) {
  const t = useT()
  const [error, setError] = useState<string | null>(null)

  const bloques = useQuery({ queryKey: ['ciber', 'bloques'], queryFn: ciberApi.bloques })

  /* ---- Qué sistema ------------------------------------------------------ */
  //
  // ACÁ ESTÁN TODOS LOS SISTEMAS, incluidos los que hoy no se pueden prender.
  //
  // Antes el servidor mandaba sólo los de UNA clase, elegida por el saldo, así
  // que marcar las plantillas de Windows como «solo paga» las hacía desaparecer
  // de esta pantalla para quien no tuviera saldo. Un ciber que esconde lo que
  // vende no vende: lo que hay que hacer es mostrarlo y decir con qué se
  // prende.
  const [sistema, setSistema] = useState<number | null>(null)
  useEffect(() => {
    if (sistema !== null || !imagenes.length) return
    const recordado = Number(sessionStorage.getItem(ELEGIDO))
    if (imagenes.some((i) => i.id === recordado)) return setSistema(recordado)
    // Y de arranque, uno que se pueda prender con el plan que viene marcado
    // --- la gratis ---. Poner adelante uno que sólo sale con saldo dejaría la
    // pantalla sin ninguna opción elegida y con el botón apagado.
    const gratuito = imagenes.find((i) => i.en_gratis)
    setSistema((gratuito ?? imagenes[0]).id)
  }, [imagenes, sistema])

  /** El sistema elegido, que es el que manda sobre qué planes se ofrecen. */
  const elegida = imagenes.find((i) => i.id === sistema) ?? null

  /* ---- Qué plan ---------------------------------------------------------- */
  //
  // `'saldo'` es el plan «usar lo que ya tengo», que sólo existe si hay saldo.
  // Se elige solo, y con razón: alguien que ya pagó no vino a pagar de nuevo.
  //
  // La gratis se ofrece SIEMPRE que la clase esté habilitada, tengas saldo o no.
  // Antes desaparecía en cuanto había un minuto comprado, y eso no era una
  // decisión de nadie: era el efecto de deducir la clase del saldo. El resultado
  // era que una sesión de prueba te descontaba tiempo que nunca decidiste gastar.
  //
  // Y CADA PLAN DEPENDE DEL SISTEMA ELEGIDO. Windows puede estar marcado «solo
  // paga»: ahí la pastilla de la gratis no se muestra, porque prometería algo
  // que el servidor va a rechazar con un 409.
  //
  // Y NO SI YA USÓ EL CUPO DEL DÍA. Ofrecer la pastilla a quien el servidor va a
  // rechazar con un 429 es prometer algo que no se va a cumplir; el porqué se
  // dice abajo, con la hora exacta en que vuelve, para que no sea una puerta
  // cerrada sin horario.
  const sinCupoGratis = Boolean(cupoGratis && cupoGratis.quedan <= 0)
  const puedeGratis = gratisHabilitada && minutosGratis > 0 && !sinCupoGratis && (elegida ? elegida.en_gratis : true)
  //
  // El saldo se ofrece SÓLO si hay saldo acumulado de verdad. Sin saldo no hay
  // botón, y si alguien lo manda igual el servidor contesta 403: la opción no
  // existe para quien no cargó tiempo.
  const puedeSaldo = minutos > 0 && (elegida ? elegida.en_paga : true)
  const [plan, setPlan] = useState<'gratis' | 'saldo' | number | null>(null)
  useEffect(() => {
    if (plan !== null) return
    /*
      LA GRATIS ES SIEMPRE LA PREDETERMINADA. NUNCA SE GASTA PLATA SOLA.

      La primera versión preseleccionaba «usar mi saldo» cuando había saldo, con
      la idea de que quien ya pagó no vino a pagar de nuevo. Suena razonable y
      está mal, porque convierte el botón grande en un botón que GASTA.

      Pasó tal cual: alguien con quince minutos comprados abrió la pantalla,
      apretó el botón sin cambiar nada --- que es lo que hace todo el mundo con
      la opción que ya viene marcada --- y la sesión le descontó del banco. Dos
      minutos de uso, dos minutos y cuarto menos de saldo, y ninguna decisión de
      gastar en el medio.

      Elegir pagar tiene que ser un acto deliberado. La gratis no cuesta nada y
      no se acumula, así que ponerla adelante no le saca nada a nadie; el saldo
      queda a un clic, marcado y con su propio botón.
    */
    if (puedeGratis) setPlan('gratis')
    else if (puedeSaldo) setPlan('saldo')
  }, [puedeSaldo, puedeGratis, plan])

  /*
    Y SI EL PLAN MARCADO DEJA DE SER POSIBLE, SE CORRIGE SOLO.

    Pasa al cambiar de sistema: se estaba en la gratis y se elige un Windows que
    es solo paga. Dejar la marca donde estaba sería dejar el botón apuntando a
    una combinación que da 409; borrarla sin más dejaría la pantalla en blanco.
    Se pasa a la que sí se puede, y si no se puede ninguna queda sin plan --- ahí
    el botón dice «elegí un plan» y abajo están los paquetes ---.
  */
  useEffect(() => {
    if (plan === 'gratis' && !puedeGratis) setPlan(puedeSaldo ? 'saldo' : null)
    else if (plan === 'saldo' && !puedeSaldo) setPlan(puedeGratis ? 'gratis' : null)
  }, [plan, puedeGratis, puedeSaldo])

  const bloqueElegido = typeof plan === 'number' ? (bloques.data || []).find((b) => b.id === plan) : null
  const total = bloqueElegido ? Number(bloqueElegido.precio) : 0
  const sinPagar = plan === 'gratis' || plan === 'saldo'

  const pagar = useMutation({
    mutationFn: (bloqueId: number) => paymentsApi.create({ bloque_id: bloqueId }),
    onSuccess: (p) => {
      if (!p.init_point) return setError(t('ciber.pick.payFailed'))
      // Antes de irse, para volver con la misma elección hecha.
      if (sistema) sessionStorage.setItem(ELEGIDO, String(sistema))
      // `location.href` y no una ventana nueva: en un teléfono una ventana
      // nueva es una pestaña que la persona pierde de vista, y volver del pago
      // tiene que devolverla acá.
      window.location.href = p.init_point
    },
    onError: (e) => setError(errorMessage(e, t('ciber.pick.payFailed')))
  })

  function seguir () {
    setError(null)
    // La clase sale de lo ELEGIDO, no del saldo: es la separación entre las dos
    // lógicas, y el servidor la valida.
    if (plan === 'gratis') return onPedir('gratis', sistema ?? undefined)
    if (plan === 'saldo') return onPedir('paga', sistema ?? undefined)
    if (typeof plan === 'number') return pagar.mutate(plan)
  }

  /*
    EL TAMAÑO ES EL DE ESTA IMAGEN EN ESTE PLAN, no uno solo para todo.

    Salía de la vidriera —el de la clase paga, o el de la gratis— y era el mismo
    número debajo de los cinco sistemas. Desde que cada plantilla puede tener su
    plan (un Windows 11 con 2 GB no arranca; un XFCE con 8 GB es hierro
    regalado), ese número decía lo que iba a pasar solamente por casualidad.
  */
  const tamanoDe = (img: typeof imagenes[number]) =>
    plan === 'gratis' ? img.tamanio_gratis : img.tamanio_paga
  const trabajando = pidiendo || pagar.isPending
  const listo = Boolean(sistema) && plan !== null && imagenes.length > 0

  return (
    <Box sx={{ mt: { xs: 2, md: 3 } }}>
      {error && <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>{error}</Alert>}

      {/* Tres columnas en escritorio, una sola apiladas en teléfono. El orden
          del DOM es el de los pasos, así que apiladas se leen 1, 2 y 3 sin que
          haya que reordenar nada. */}
      <Box sx={{
        display: 'grid',
        gap: 2.5,
        alignItems: 'start',
        gridTemplateColumns: { xs: '1fr', md: '1.15fr 1fr', lg: '1.1fr .95fr .95fr' }
      }}>
        {/* ---- 1. El sistema --------------------------------------------- */}
        <Box sx={{ ...vidrio(), p: { xs: 2, sm: 2.75 } }}>
          <Encabezado n={1} color="cian" texto={t('ciber.pick.step1')} />

          {imagenes.length === 0
            ? <Alert severity="info" sx={{ mt: 2 }}>{t('ciber.pick.noImages')}</Alert>
            : (
              <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: '1fr 1fr', mt: 2.5 }}>
                {imagenes.map((img, i) => (
                  <TarjetaDeSistema
                    key={img.id}
                    letra={String.fromCharCode(65 + i)}
                    img={img}
                    elegido={sistema === img.id}
                    especificaciones={t('ciber.pick.specs', {
                      vcpus: tamanoDe(img).vcpus,
                      ram: Math.round(tamanoDe(img).memoria_mb / 1024),
                      disco: tamanoDe(img).disco_gb
                    })}
                    soloConSaldo={!img.en_gratis}
                    onElegir={() => setSistema(img.id)}
                  />
                ))}
              </Box>
              )}
        </Box>

        {/* ---- 2. El tiempo ---------------------------------------------- */}
        <Box sx={{ ...vidrio(), p: { xs: 2, sm: 2.75 } }}>
          <Encabezado n={2} color="violeta" texto={t('ciber.pick.step2')} />

          <Stack spacing={1.5} sx={{ mt: 2.5 }}>
            {/* La gratis va PRIMERA porque es la predeterminada, y el orden de
                la lista tiene que decir lo mismo que la marca. */}
            {puedeGratis && (
              <Pastilla
                color="verde"
                icono={<CardGiftcardIcon />}
                titulo={`${minutosGratis} min`}
                detalle={cupoGratis
                  // Decir cuántas le quedan ANTES de que pida. Un cupo del que
                  // uno se entera al agotarlo es indistinguible de una falla.
                  ? `${t('ciber.pick.freePlan')}: $0 · ${t('ciber.pick.freeLeft', { n: cupoGratis.quedan })}`
                  : `${t('ciber.pick.freePlan')}: $0`}
                elegido={plan === 'gratis'}
                onElegir={() => setPlan('gratis')}
              />
            )}

            {puedeSaldo && (
              <Pastilla
                color="cian"
                icono={<WalletIcon />}
                titulo={t('ciber.pick.useMine', { n: Math.floor(minutos) })}
                detalle={t('ciber.pick.useMineBody')}
                elegido={plan === 'saldo'}
                onElegir={() => setPlan('saldo')}
              />
            )}

            {(bloques.data || []).map((b, i) => (
              <Pastilla
                key={b.id}
                color={COLORES_DE_PLAN[i % COLORES_DE_PLAN.length]}
                icono={i === 0 ? <ScheduleIcon /> : i === 1 ? <TimerIcon /> : <HourglassIcon />}
                titulo={b.nombre}
                detalle={t('ciber.pick.perHour', { n: Number(b.por_hora).toLocaleString('es-AR') })}
                importe={`$${Number(b.precio).toLocaleString('es-AR')}`}
                elegido={plan === b.id}
                onElegir={() => setPlan(b.id)}
              />
            ))}

            {!gratisHabilitada && minutos <= 0 && (
              <Typography variant="caption" sx={{ color: TINTA.textoTenue }}>{t('ciber.pick.freeOff')}</Typography>
            )}

            {/* Por qué no está la gratis para ESTE sistema. Sin esta línea, la
                pastilla simplemente no aparece y no hay forma de saber si es
                por el sistema elegido o porque el ciber la apagó. */}
            {elegida && !elegida.en_gratis && (
              <Typography variant="caption" sx={{ color: TINTA.textoTenue, lineHeight: 1.5 }}>
                {t('ciber.pick.paidOnlyBody', { sistema: elegida.nombre })}
              </Typography>
            )}

            {/* Se acabó el cupo del día. Con la hora a la que vuelve: sin ella
                esto manda a probar de nuevo cada cinco minutos. */}
            {sinCupoGratis && (
              <Typography variant="caption" sx={{ color: TINTA.textoTenue, lineHeight: 1.5 }}>
                {t('ciber.pick.freeSpent', {
                  n: cupoGratis!.tope,
                  hora: horaDeVuelta(cupoGratis!.libera_en)
                })}
              </Typography>
            )}
          </Stack>

          <Box sx={{ mt: 2.5, pt: 2, borderTop: `1px solid ${TINTA.borde}`, textAlign: 'center' }}>
            <Typography variant="caption" sx={{ color: TINTA.textoTenue }}>{t('ciber.pick.total')}</Typography>
            <Typography sx={{ fontSize: 34, fontWeight: 900, letterSpacing: '-.03em', ...textoNeon(total > 0 ? 'cian' : 'verde') }}>
              ${total.toLocaleString('es-AR')}
            </Typography>
          </Box>
        </Box>

        {/* ---- 3. Pagar y prender ---------------------------------------- */}
        <Stack spacing={2.5} sx={{ gridColumn: { md: '1 / -1', lg: 'auto' } }}>
          <Box sx={{ ...vidrio({ borde: 'cian' }), p: 2.75, textAlign: 'center' }}>
            <ComputerIcon sx={{ fontSize: 44, color: NEON.cian, filter: `drop-shadow(0 0 18px ${hexA(NEON.cian, .55)})` }} />
            <Typography sx={{ fontWeight: 800, fontSize: 19, mt: 0.5 }}>{t('ciber.pick.youHaveTitle')}</Typography>
            <Typography variant="body2" sx={{ color: TINTA.textoTenue, mt: 0.5 }}>
              {minutos > 0 ? t('ciber.pick.youHave', { n: Math.floor(minutos) }) : t('ciber.pick.youHaveNone')}
            </Typography>
          </Box>

          <Box sx={{ ...vidrio(), p: 2.75 }}>
            <Encabezado n={3} color="verde" texto={t('ciber.pick.step3')} />

            {/* El aviso del medio de pago va ANTES del botón y no después: es la
                pregunta que frena la compra («¿me van a pedir la tarjeta?»), y
                responderla debajo del botón es responderla tarde. */}
            <Box sx={{ mt: 2, mb: 2.5, p: 1.75, borderRadius: 2, background: hexA(NEON.cian, 0.06), border: `1px solid ${hexA(NEON.cian, 0.2)}` }}>
              <Typography sx={{ fontWeight: 800, fontSize: 14, ...textoNeon('cian') }}>{t('ciber.pick.onlyMp')}</Typography>
              <Typography variant="caption" sx={{ color: TINTA.textoTenue, display: 'block', mt: 0.5, lineHeight: 1.5 }}>
                {t('ciber.pick.onlyMpBody')}
              </Typography>
            </Box>

            <Button
              fullWidth
              size="large"
              disabled={!listo || trabajando}
              onClick={seguir}
              sx={{
                ...neon('cian', { relleno: true }),
                py: 1.8,
                fontSize: 16,
                borderRadius: 2.5,
                flexDirection: 'column',
                lineHeight: 1.25,
                '&.Mui-disabled': {
                  background: hexA(NEON.cian, 0.08),
                  color: TINTA.textoTenue,
                  border: `1px solid ${TINTA.borde}`,
                  boxShadow: 'none'
                }
              }}
            >
              {trabajando
                ? t('ciber.pick.preparing')
                : plan === null
                  ? t('ciber.pick.pickPlan')
                  : sinPagar ? t('ciber.pick.start') : t('ciber.pick.payAndStart')}
              {!trabajando && plan !== null && (
                <Typography component="span" sx={{ fontSize: 12, fontWeight: 700, opacity: 0.75 }}>
                  {t('ciber.pick.total')}: ${total.toLocaleString('es-AR')}
                </Typography>
              )}
            </Button>

            {/* El canje, plegado y al final: quien tiene un código lo está
                buscando; quien no lo tiene no debería tener que leerlo. */}
            <Box sx={{ mt: 2 }}>
              <CanjearCodigo />
            </Box>
          </Box>
        </Stack>
      </Box>
    </Box>
  )
}

/* -------------------------------------------------------------------------
 * Las piezas
 * ---------------------------------------------------------------------- */

/** El número del paso y su título. */
function Encabezado ({ n, color, texto }: { n: number, color: ColorNeon, texto: string }) {
  return (
    <Stack direction="row" spacing={1.5} alignItems="center">
      <Box sx={{
        width: 30,
        height: 30,
        borderRadius: '50%',
        display: 'grid',
        placeItems: 'center',
        fontSize: 14,
        fontWeight: 900,
        flexShrink: 0,
        border: `1px solid ${hexA(NEON[color], 0.55)}`,
        background: hexA(NEON[color], 0.1),
        boxShadow: `0 0 18px -8px ${hexA(NEON[color], 0.9)}`,
        ...textoNeon(color)
      }}>
        {n}
      </Box>
      <Typography sx={{ fontWeight: 800, fontSize: 15.5, textTransform: 'uppercase', letterSpacing: '.04em' }}>
        {texto}
      </Typography>
    </Stack>
  )
}

/**
 * La tarjeta de un sistema.
 *
 * La letra (A, B, C…) no es decoración: es lo que hace que se pueda hablar de
 * «la B» sin leer el nombre completo, que en estas plantillas tiene siete
 * palabras. Las especificaciones aparecen SÓLO en la elegida --- repetirlas en
 * las cinco es cinco veces el mismo dato ocupando el lugar del logo, que es lo
 * que de verdad se mira.
 */
function TarjetaDeSistema ({ letra, img, elegido, especificaciones, soloConSaldo, onElegir }: {
  letra: string
  img: { id: number, nombre: string, familia: string, logo?: string | null }
  elegido: boolean
  especificaciones: string
  /** No entra en la sesión gratis: se puede ver y elegir, pero se prende con saldo. */
  soloConSaldo: boolean
  onElegir: () => void
}) {
  const t = useT()
  const color: ColorNeon = img.familia === 'windows' ? 'cian' : 'magenta'
  return (
    <Box
      role="radio"
      aria-checked={elegido}
      tabIndex={0}
      onClick={onElegir}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onElegir() } }}
      sx={{
        cursor: 'pointer',
        position: 'relative',
        p: 1.75,
        borderRadius: 2.5,
        textAlign: 'center',
        transition: 'border-color .15s, background .15s, box-shadow .15s',
        border: `1px solid ${elegido ? hexA(NEON[color], 0.7) : TINTA.borde}`,
        background: elegido ? hexA(NEON[color], 0.1) : 'rgba(255,255,255,.02)',
        boxShadow: elegido ? `0 0 26px -10px ${hexA(NEON[color], 0.95)}` : 'none',
        color: elegido ? NEON[color] : TINTA.textoTenue,
        '&:hover': { borderColor: hexA(NEON[color], 0.5) },
        '&:focus-visible': { outline: `2px solid ${NEON[color]}`, outlineOffset: 2 }
      }}
    >
      <Typography sx={{ position: 'absolute', top: 8, left: 10, fontSize: 11, fontWeight: 900, opacity: 0.85 }}>
        {letra}
      </Typography>
      <Box sx={{ position: 'absolute', top: 9, right: 10, width: 13, height: 13, borderRadius: '50%', border: `2px solid ${elegido ? NEON[color] : TINTA.borde}`, background: elegido ? NEON[color] : 'transparent', boxShadow: elegido ? `0 0 10px ${NEON[color]}` : 'none' }} />

      <Box sx={{ display: 'flex', justifyContent: 'center', mt: 1.5, mb: 1.25 }}>
        <LogoDeSistema nombre={img.nombre} familia={img.familia} logo={img.logo} tamano={elegido ? 52 : 44} />
      </Box>
      <Typography sx={{ fontSize: 12.5, fontWeight: 800, lineHeight: 1.25, color: elegido ? TINTA.texto : TINTA.textoTenue }}>
        {img.nombre}
      </Typography>
      {/* El cartel va en la tarjeta y no en un aviso aparte: la pregunta
          «¿por qué no me deja gratis?» se hace mirando el sistema, y es ahí
          donde tiene que estar la respuesta. */}
      {soloConSaldo && (
        <Typography sx={{
          display: 'inline-block',
          mt: 0.75,
          px: 0.9,
          py: 0.15,
          borderRadius: 1,
          fontSize: 9.5,
          fontWeight: 900,
          letterSpacing: '.06em',
          textTransform: 'uppercase',
          border: `1px solid ${hexA(NEON.ambar, 0.5)}`,
          background: hexA(NEON.ambar, 0.1),
          ...textoNeon('ambar')
        }}>
          {t('ciber.pick.paidOnly')}
        </Typography>
      )}
      {elegido && especificaciones && (
        <Typography sx={{ fontSize: 10.5, mt: 0.75, color: TINTA.textoTenue, lineHeight: 1.35 }}>
          {especificaciones}
        </Typography>
      )}
    </Box>
  )
}

/** Un plan de tiempo. */
function Pastilla ({ color, icono, titulo, detalle, importe, elegido, onElegir }: {
  color: ColorNeon
  icono: React.ReactNode
  titulo: string
  detalle: string
  importe?: string
  elegido: boolean
  onElegir: () => void
}) {
  const c = NEON[color]
  return (
    <Box
      role="radio"
      aria-checked={elegido}
      tabIndex={0}
      onClick={onElegir}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onElegir() } }}
      sx={{
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        px: 2,
        py: 1.6,
        borderRadius: 999,
        transition: 'border-color .15s, background .15s, box-shadow .15s',
        border: `1px solid ${elegido ? hexA(c, 0.75) : TINTA.borde}`,
        background: elegido
          ? `linear-gradient(100deg, ${hexA(c, 0.22)}, ${hexA(c, 0.07)})`
          : 'rgba(255,255,255,.02)',
        boxShadow: elegido ? `0 0 28px -12px ${hexA(c, 1)}, inset 0 1px 0 rgba(255,255,255,.08)` : 'none',
        '&:hover': { borderColor: hexA(c, 0.55) },
        '&:focus-visible': { outline: `2px solid ${c}`, outlineOffset: 2 }
      }}
    >
      <Box sx={{ display: 'flex', color: elegido ? c : TINTA.textoTenue, filter: elegido ? `drop-shadow(0 0 10px ${hexA(c, .8)})` : 'none' }}>
        {icono}
      </Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        {/* Sin partir: «30 minutos» en dos renglones se lee como dos cosas. Si
            no entra, se recorta con puntos suspensivos, que al menos deja claro
            que hay más. */}
        <Typography sx={{ fontWeight: 800, fontSize: 15.5, lineHeight: 1.25, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: elegido ? TINTA.texto : TINTA.textoTenue }}>
          {titulo}
        </Typography>
        <Typography sx={{ fontSize: 11.5, color: TINTA.textoTenue, lineHeight: 1.3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{detalle}</Typography>
      </Box>
      {importe && (
        <Typography sx={{ fontWeight: 900, fontSize: 17, flexShrink: 0, ...(elegido ? textoNeon(color) : { color: TINTA.textoTenue }) }}>
          {importe}
        </Typography>
      )}
      <Box sx={{ flexShrink: 0, width: 15, height: 15, borderRadius: '50%', border: `2px solid ${elegido ? c : TINTA.borde}`, background: elegido ? c : 'transparent', boxShadow: elegido ? `0 0 10px ${c}` : 'none' }} />
    </Box>
  )
}
