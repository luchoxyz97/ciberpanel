import { Box, Button, Container, Stack, Typography, Accordion, AccordionSummary, AccordionDetails } from '@mui/material'
import { useQuery } from '@tanstack/react-query'
import { Link as RouterLink } from 'react-router-dom'
import ExpandMoreIcon from '@mui/icons-material/ExpandMore'
import BoltIcon from '@mui/icons-material/BoltOutlined'
import CloudOffIcon from '@mui/icons-material/CloudOffOutlined'
import DeleteSweepIcon from '@mui/icons-material/DeleteSweepOutlined'
import { ciberApi } from '../../api/ciber'
import { useAuthStore } from '../../auth/store'
import { usePublicSettings } from '../../app/usePanelName'
import { useT } from '../../i18n/t'
import { FondoDelCiber } from '../../theme/ciber/FondoDelCiber'
import { hexA, NEON, TINTA, neon, vidrio, textoNeon } from '../../theme/ciber/piezas'
import { Kicker, Paso, Resplandor, Seccion } from './piezas'

/**
 * La puerta del negocio.
 *
 * ------------------------------------------------------------------------
 * QUÉ TRABAJO HACE ESTA PANTALLA
 * ------------------------------------------------------------------------
 *
 * Uno solo: que alguien que NO sabe qué es esto entienda, en veinte segundos,
 * qué le soluciona y cuánto le sale. Todo lo que no sirva para eso sobra.
 *
 * Por eso el orden es el de las preguntas que alguien se hace, y en ese orden:
 *
 *   1. ¿Qué es?            el título y una frase.
 *   2. ¿A mí me sirve?     cuatro situaciones concretas, no adjetivos.
 *   3. ¿Cómo se usa?       tres pasos.
 *   4. ¿Qué me dan?        la máquina, con números de verdad.
 *   5. ¿Cuánto sale?       los precios, de verdad también.
 *   6. ¿Y si…?             las seis preguntas que frenan una compra.
 *
 * ------------------------------------------------------------------------
 * LOS NÚMEROS SALEN DEL SERVIDOR
 * ------------------------------------------------------------------------
 *
 * Ni un precio, ni un tamaño de máquina, ni los minutos de la prueba gratis
 * están escritos acá: vienen de `/vidriera`, que los lee de las mismas tablas
 * que edita el panel. Una página de venta con un precio viejo es peor que no
 * tener página: el cliente llega al pago con otro número y se va.
 *
 * Y mientras la consulta viaja, la página se dibuja igual. Los números tienen
 * respaldo y las secciones que dependen de datos —los sistemas, los precios— se
 * dibujan vacías y se llenan solas. Una pantalla de carga en la puerta del
 * negocio es gente que se va antes de haber visto nada.
 */
export function LandingPage () {
  const t = useT()
  const { data: ajustes } = usePublicSettings()
  const autenticado = useAuthStore((s) => Boolean(s.accessToken))

  const vidriera = useQuery({
    queryKey: ['vidriera'],
    queryFn: ciberApi.vidriera,
    // Cambia cuando un administrador toca precios, o sea casi nunca. Sin esto,
    // react-query lo revalidaría en cada foco de ventana.
    staleTime: 5 * 60_000,
    retry: 1
  })

  const v = vidriera.data
  const gratis = v?.gratis ?? null
  const tamano = v?.paga ?? v?.gratis ?? null
  const entrar = autenticado ? '/ciber' : '/login'

  return (
    <Box className="piel-ciber" sx={{ minHeight: '100vh', color: TINTA.texto }}>
      <FondoDelCiber />
      <BarraDeLaLanding autenticado={autenticado} nombre={ajustes?.panel_name} logo={ajustes?.logo_url} />

      <Container maxWidth="lg" sx={{ position: 'relative' }}>
        {/* ---- 1. Qué es -------------------------------------------------- */}
        <Box
          component="header"
          sx={{
            position: 'relative',
            pt: { xs: 8, md: 14 },
            pb: { xs: 6, md: 10 },
            textAlign: { xs: 'center', md: 'left' }
          }}
        >
          <Resplandor color="violeta" tamano={700} sx={{ top: -180, left: -260, opacity: 0.5 }} />
          <Resplandor color="cian" tamano={560} sx={{ top: 40, right: -220, opacity: 0.4 }} />

          <Box sx={{ position: 'relative', maxWidth: 760 }}>
            <Kicker>{t('landing.hero.kicker')}</Kicker>
            <Typography
              component="h1"
              sx={{
                fontSize: { xs: 40, sm: 54, md: 68 },
                fontWeight: 900,
                lineHeight: 1.03,
                letterSpacing: '-.035em',
                // El salto de línea del título viene del texto y no de un <br/>:
                // en inglés el corte cae en otro lado, y un <br/> fijo lo
                // rompería.
                whiteSpace: 'pre-line',
                mb: 3,
                // El degradé arranca en blanco y termina en cian, sin pasar por
                // el magenta: sobre la ciudad, el magenta del final quedaba en
                // 2,8:1 de contraste --- por debajo de lo que se puede leer --- y
                // justo en la palabra más grande de la página.
                background: `linear-gradient(120deg, #FFFFFF 0%, #DCE9FF 45%, ${NEON.cian} 100%)`,
                textShadow: '0 2px 24px rgba(0,0,0,.55)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                backgroundClip: 'text'
              }}
            >
              {t('landing.hero.title')}
            </Typography>
            <Typography sx={{ fontSize: { xs: 16.5, md: 20 }, lineHeight: 1.6, color: '#C3D2EC', maxWidth: 620, mb: 4, textShadow: '0 1px 14px rgba(0,0,0,.7)' }}>
              {t('landing.hero.sub')}
            </Typography>

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mb: 4, justifyContent: { xs: 'center', md: 'flex-start' } }}>
              <Button
                component={RouterLink}
                to={entrar}
                size="large"
                sx={{ ...neon('cian', { relleno: true }), px: 4, py: 1.6, fontSize: 16, borderRadius: 2 }}
              >
                {gratis ? t('landing.hero.cta', { n: gratis.minutos }) : t('landing.hero.ctaNoFree')}
              </Button>
              <Button href="#sistemas" size="large" sx={{ ...neon('violeta'), px: 3.5, py: 1.6, fontSize: 15, borderRadius: 2 }}>
                {t('landing.hero.ctaSecond')}
              </Button>
            </Stack>

            <Stack direction="row" spacing={3} flexWrap="wrap" useFlexGap sx={{ justifyContent: { xs: 'center', md: 'flex-start' } }}>
              <Insignia icono={<BoltIcon fontSize="small" />} color="ambar">{t('landing.hero.badgeA')}</Insignia>
              <Insignia icono={<CloudOffIcon fontSize="small" />} color="cian">{t('landing.hero.badgeB')}</Insignia>
              <Insignia icono={<DeleteSweepIcon fontSize="small" />} color="magenta">{t('landing.hero.badgeC')}</Insignia>
            </Stack>
          </Box>
        </Box>

        {/* ---- 2. A mí me sirve ------------------------------------------- */}
        <Seccion titulo={t('landing.problem.title')} bajada={t('landing.problem.sub')}>
          <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' } }}>
            {([
              ['a', 'cian'], ['b', 'violeta'], ['c', 'magenta'], ['d', 'ambar']
            ] as const).map(([k, color]) => (
              <Box key={k} sx={{ ...vidrio({ borde: color }), p: { xs: 2.5, md: 3.5 } }}>
                <Typography sx={{ fontWeight: 800, fontSize: 19, mb: 1, ...textoNeon(color) }}>
                  {t(`landing.problem.${k}.title`)}
                </Typography>
                <Typography sx={{ color: TINTA.textoTenue, lineHeight: 1.65, fontSize: 15 }}>
                  {t(`landing.problem.${k}.body`, {
                    ram: tamano ? Math.round(tamano.memoria_mb / 1024) : 4,
                    disco: tamano ? tamano.disco_gb : 40
                  })}
                </Typography>
              </Box>
            ))}
          </Box>
        </Seccion>

        {/* ---- 3. Cómo se usa --------------------------------------------- */}
        <Seccion id="como" titulo={t('landing.how.title')} bajada={t('landing.how.sub')}>
          <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', md: 'repeat(3, 1fr)' } }}>
            {([['a', 'cian'], ['b', 'violeta'], ['c', 'verde']] as const).map(([k, color], i) => (
              <Box key={k} sx={{ ...vidrio(), p: { xs: 2.5, md: 3.5 } }}>
                <Paso n={i + 1} color={color} />
                <Typography sx={{ fontWeight: 800, fontSize: 18, mt: 2, mb: 1 }}>{t(`landing.how.${k}.title`)}</Typography>
                <Typography sx={{ color: TINTA.textoTenue, lineHeight: 1.65, fontSize: 15 }}>{t(`landing.how.${k}.body`)}</Typography>
              </Box>
            ))}
          </Box>
        </Seccion>

        {/* ---- 4. Qué me dan ---------------------------------------------- */}
        <Seccion id="sistemas" titulo={t('landing.systems.title')} bajada={t('landing.systems.sub')} sx={{ position: 'relative' }}>
          <Resplandor color="cian" tamano={620} sx={{ top: 60, left: -300, opacity: 0.3 }} />
          <Box sx={{ position: 'relative', display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', md: '1.4fr 1fr' } }}>
            <Stack spacing={2}>
              {(v?.sistemas ?? []).map((s) => (
                <Box key={s.nombre} sx={{ ...vidrio({ borde: s.familia === 'windows' ? 'cian' : 'magenta' }), p: 2.5, display: 'flex', gap: 2, alignItems: 'center' }}>
                  <LogoDelSistema familia={s.familia} logo={s.logo} />
                  <Box sx={{ minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 800, fontSize: 17 }}>{s.nombre}</Typography>
                    <Typography sx={{ color: TINTA.textoTenue, fontSize: 13.5, mt: 0.3 }}>
                      {t('landing.systems.specs', {
                        vcpus: tamano ? tamano.vcpus : 2,
                        ram: Math.round(s.memoria_mb / 1024),
                        disco: s.disco_gb
                      })}
                    </Typography>
                  </Box>
                </Box>
              ))}
            </Stack>

            <Box sx={{ ...vidrio(), p: 3 }}>
              <Typography sx={{ fontWeight: 800, fontSize: 17, mb: 2 }}>{t('landing.systems.included')}</Typography>
              <Stack spacing={1.4}>
                {(['incA', 'incB', 'incC', 'incD'] as const).map((k) => (
                  <Stack key={k} direction="row" spacing={1.4} alignItems="flex-start">
                    <Box sx={{ mt: '7px', width: 6, height: 6, borderRadius: '50%', flexShrink: 0, background: NEON.verde, boxShadow: `0 0 8px ${NEON.verde}` }} />
                    <Typography sx={{ color: TINTA.textoTenue, fontSize: 14.5, lineHeight: 1.5 }}>{t(`landing.systems.${k}`)}</Typography>
                  </Stack>
                ))}
              </Stack>
            </Box>
          </Box>
        </Seccion>

        {/* ---- 5. Cuánto sale --------------------------------------------- */}
        <Seccion id="precios" titulo={t('landing.prices.title')} bajada={t('landing.prices.sub')} sx={{ position: 'relative' }}>
          <Resplandor color="magenta" tamano={620} sx={{ top: 0, right: -300, opacity: 0.32 }} />
          <Box sx={{ position: 'relative', display: 'grid', gap: 2.5, gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr', md: `repeat(${Math.min(4, 1 + (v?.bloques.length ?? 3))}, 1fr)` } }}>
            {gratis && (
              <TarjetaDePrecio
                color="verde"
                titulo={t('landing.prices.free')}
                importe="$0"
                pie={t('landing.prices.freeBody', { n: gratis.minutos })}
                destino={entrar}
                cta={t('landing.prices.choose')}
              />
            )}
            {(v?.bloques ?? []).map((b, i) => (
              <TarjetaDePrecio
                key={b.nombre}
                color={(['cian', 'violeta', 'ambar'] as const)[i % 3]}
                titulo={b.nombre}
                importe={`$${b.precio.toLocaleString('es-AR')}`}
                pie={t('landing.prices.perHour', { n: Math.round(b.precio / (b.minutos / 60)).toLocaleString('es-AR') })}
                destino={entrar}
                cta={t('landing.prices.choose')}
              />
            ))}
          </Box>

          <Box sx={{ ...vidrio(), mt: 3, p: 2.5, display: 'flex', gap: 2, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography sx={{ fontWeight: 800, ...textoNeon('cian') }}>{t('landing.prices.only')}</Typography>
            <Typography sx={{ color: TINTA.textoTenue, fontSize: 14.5, flex: 1, minWidth: 260 }}>{t('landing.prices.onlyBody')}</Typography>
          </Box>
        </Seccion>

        {/* ---- 6. Y si… --------------------------------------------------- */}
        <Seccion id="preguntas" titulo={t('landing.faq.title')}>
          <Stack spacing={1.5}>
            {(['a', 'b', 'c', 'd', 'e', 'f'] as const).map((k) => (
              <Accordion
                key={k}
                disableGutters
                elevation={0}
                sx={{
                  ...vidrio(),
                  '&::before': { display: 'none' },
                  '& .MuiAccordionSummary-root': { px: 2.5, minHeight: 62 },
                  '& .MuiAccordionSummary-content': { my: 1.5 },
                  '& .MuiAccordionDetails-root': { px: 2.5, pt: 0, pb: 2.5 }
                }}
              >
                <AccordionSummary expandIcon={<ExpandMoreIcon sx={{ color: NEON.cian }} />}>
                  <Typography sx={{ fontWeight: 700, fontSize: 16 }}>{t(`landing.faq.${k}.q`)}</Typography>
                </AccordionSummary>
                <AccordionDetails>
                  <Typography sx={{ color: TINTA.textoTenue, lineHeight: 1.7, fontSize: 15 }}>{t(`landing.faq.${k}.a`)}</Typography>
                </AccordionDetails>
              </Accordion>
            ))}
          </Stack>
        </Seccion>

        {/* ---- El cierre --------------------------------------------------- */}
        <Box sx={{ position: 'relative', textAlign: 'center', py: { xs: 8, md: 12 } }}>
          <Resplandor color="cian" tamano={760} sx={{ top: -60, left: '50%', transform: 'translateX(-50%)', opacity: 0.35 }} />
          <Box sx={{ position: 'relative' }}>
            <Typography component="h2" sx={{ fontSize: { xs: 32, md: 46 }, fontWeight: 900, letterSpacing: '-.03em', mb: 2 }}>
              {t('landing.final.title')}
            </Typography>
            <Typography sx={{ color: TINTA.textoTenue, fontSize: { xs: 16, md: 18 }, maxWidth: 560, mx: 'auto', mb: 4, lineHeight: 1.6 }}>
              {gratis ? t('landing.final.sub', { n: gratis.minutos }) : t('landing.final.subNoFree')}
            </Typography>
            <Button
              component={RouterLink}
              to={entrar}
              size="large"
              sx={{ ...neon('cian', { relleno: true }), px: 5, py: 1.8, fontSize: 17, borderRadius: 2 }}
            >
              {gratis ? t('landing.hero.cta', { n: gratis.minutos }) : t('landing.hero.ctaNoFree')}
            </Button>
          </Box>
        </Box>

        <Box
          component="footer"
          sx={{
            py: 4,
            borderTop: `1px solid ${TINTA.borde}`,
            display: 'flex',
            gap: 2,
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            color: TINTA.textoTenue,
            fontSize: 13.5
          }}
        >
          <span>{t('landing.footer.by', { name: ajustes?.panel_name || 'LuchoVMs' })}</span>
          {ajustes?.support_email && (
            <Box component="a" href={`mailto:${ajustes.support_email}`} sx={{ color: NEON.cian, textDecoration: 'none', '&:hover': { textDecoration: 'underline' } }}>
              {t('landing.footer.support')}
            </Box>
          )}
        </Box>
      </Container>
    </Box>
  )
}

/* -------------------------------------------------------------------------
 * Piezas privadas de esta pantalla
 * ---------------------------------------------------------------------- */

function Insignia ({ icono, color, children }: { icono: React.ReactNode, color: 'cian' | 'magenta' | 'ambar', children: React.ReactNode }) {
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ color: TINTA.textoTenue, fontSize: 14 }}>
      <Box sx={{ display: 'flex', color: NEON[color] }}>{icono}</Box>
      <span>{children}</span>
    </Stack>
  )
}

function TarjetaDePrecio ({ color, titulo, importe, pie, destino, cta }: {
  color: 'verde' | 'cian' | 'violeta' | 'ambar'
  titulo: string, importe: string, pie: string, destino: string, cta: string
}) {
  return (
    <Box sx={{ ...vidrio({ borde: color }), p: 3, display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography sx={{ fontWeight: 700, fontSize: 15, color: TINTA.textoTenue }}>{titulo}</Typography>
      <Typography sx={{ fontSize: 38, fontWeight: 900, letterSpacing: '-.03em', lineHeight: 1.05, ...textoNeon(color) }}>
        {importe}
      </Typography>
      <Typography sx={{ color: TINTA.textoTenue, fontSize: 13.5, flex: 1 }}>{pie}</Typography>
      <Button component={RouterLink} to={destino} sx={{ ...neon(color), mt: 1.5, borderRadius: 2, py: 1 }}>{cta}</Button>
    </Box>
  )
}

/**
 * El logo del sistema.
 *
 * Si la plantilla tiene uno cargado se usa ése; si no, una inicial dentro de un
 * cuadrado de neón. Un hueco vacío en una lista de tres productos se lee como
 * que falta algo.
 */
function LogoDelSistema ({ familia, logo }: { familia: string, logo: string | null }) {
  const color = familia === 'windows' ? NEON.cian : NEON.magenta
  if (logo) {
    return <Box component="img" src={logo} alt="" sx={{ width: 44, height: 44, objectFit: 'contain', flexShrink: 0 }} />
  }
  return (
    <Box
      sx={{
        width: 44,
        height: 44,
        flexShrink: 0,
        borderRadius: 2,
        display: 'grid',
        placeItems: 'center',
        fontWeight: 900,
        fontSize: 20,
        color,
        border: `1px solid ${hexA(color, 0.4)}`,
        background: hexA(color, 0.08),
        boxShadow: `0 0 20px -10px ${color}`
      }}
    >
      {familia === 'windows' ? '⊞' : '🐧'}
    </Box>
  )
}

/** La barra de arriba. Fija, translúcida, y con los anclajes de la página. */
function BarraDeLaLanding ({ autenticado, nombre, logo }: { autenticado: boolean, nombre?: string | null, logo?: string | null }) {
  const t = useT()
  return (
    <Box
      component="nav"
      sx={{
        position: 'sticky',
        top: 0,
        zIndex: 10,
        backdropFilter: 'blur(14px)',
        WebkitBackdropFilter: 'blur(14px)',
        background: 'rgba(5,7,15,.72)',
        borderBottom: `1px solid ${TINTA.borde}`
      }}
    >
      <Container maxWidth="lg" sx={{ display: 'flex', alignItems: 'center', gap: 2, height: 62 }}>
        <Box component={RouterLink} to="/" sx={{ display: 'flex', alignItems: 'center', gap: 1.2, textDecoration: 'none', color: TINTA.texto, fontWeight: 800 }}>
          {logo
            ? <Box component="img" src={logo} alt="" sx={{ height: 26 }} />
            : <Box sx={{ width: 10, height: 10, borderRadius: '50%', background: NEON.cian, boxShadow: `0 0 12px ${NEON.cian}` }} />}
          {nombre || 'LuchoVMs'}
        </Box>

        {/* Los anclajes se esconden en pantalla chica: en un teléfono, cuatro
            enlaces al lado del logo dejan al botón de entrar fuera de la
            pantalla, que es lo único que no puede faltar. */}
        <Stack direction="row" spacing={3} sx={{ ml: 3, display: { xs: 'none', md: 'flex' } }}>
          {([['#como', 'how'], ['#sistemas', 'systems'], ['#precios', 'prices'], ['#preguntas', 'faq']] as const).map(([href, k]) => (
            <Box
              key={k}
              component="a"
              href={href}
              sx={{
                color: TINTA.textoTenue,
                textDecoration: 'none',
                fontSize: 14.5,
                fontWeight: 600,
                '&:hover': { color: NEON.cian }
              }}
            >
              {t(`landing.nav.${k}`)}
            </Box>
          ))}
        </Stack>

        <Box sx={{ flex: 1 }} />
        <Button component={RouterLink} to={autenticado ? '/ciber' : '/login'} sx={{ ...neon('cian', { relleno: true }), px: 2.5, borderRadius: 2 }}>
          {autenticado ? t('landing.nav.myPc') : t('landing.nav.enter')}
        </Button>
      </Container>
    </Box>
  )
}
