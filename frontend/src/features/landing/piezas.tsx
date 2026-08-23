import { Box, Typography } from '@mui/material'
import type { SxProps, Theme } from '@mui/material/styles'
import { hexA, NEON, TINTA, textoNeon, type ColorNeon } from '../../theme/ciber/piezas'

/**
 * Las piezas repetidas de la página de inicio.
 *
 * Están acá y no en `theme/ciber/piezas.ts` porque aquéllas son estilos —objetos
 * `sx` que cualquier pantalla del cliente usa— y éstas son COMPONENTES con
 * estructura propia, que sólo tienen sentido en una página de venta: una
 * sección con su título, una tarjeta con número, un resplandor detrás de algo.
 */

/** Una sección con su título y su bajada. */
export function Seccion ({ id, titulo, bajada, children, sx }: {
  id?: string
  titulo: string
  bajada?: string
  children: React.ReactNode
  sx?: SxProps<Theme>
}) {
  return (
    <Box
      component="section"
      id={id}
      sx={{
        // `scroll-margin-top` y no un espaciador: los enlaces del menú saltan a
        // estos anclajes, y sin esto el título queda tapado por la barra fija.
        scrollMarginTop: 88,
        py: { xs: 7, md: 11 },
        ...sx
      }}
    >
      <Typography
        component="h2"
        sx={{
          fontSize: { xs: 28, md: 40 },
          fontWeight: 800,
          letterSpacing: '-.02em',
          lineHeight: 1.1,
          mb: bajada ? 1.5 : 4,
          color: TINTA.texto
        }}
      >
        {titulo}
      </Typography>
      {bajada && (
        <Typography sx={{ color: TINTA.textoTenue, fontSize: { xs: 15, md: 18 }, maxWidth: 640, mb: 4.5, lineHeight: 1.6 }}>
          {bajada}
        </Typography>
      )}
      {children}
    </Box>
  )
}

/**
 * Un resplandor de color detrás de algo.
 *
 * Es el PNG generado por `scripts/generar-arte.mjs` y no un `radial-gradient`
 * de CSS, y la diferencia se ve: el degradé radial de CSS interpola en el
 * espacio de color de la pantalla y sobre un fondo oscuro deja un anillo gris
 * en el borde --- el mismo problema del bandeado ---. El PNG lleva el grano
 * adentro y se funde sin dejar contorno.
 */
export function Resplandor ({ color, tamano = 520, sx }: { color: ColorNeon, tamano?: number, sx?: SxProps<Theme> }) {
  return (
    <Box
      aria-hidden
      sx={{
        position: 'absolute',
        width: tamano,
        height: tamano,
        pointerEvents: 'none',
        opacity: 0.55,
        backgroundImage: `url(/arte/resplandor-${color}.png)`,
        backgroundSize: '100% 100%',
        ...sx
      }}
    />
  )
}

/** El numerito de un paso, con su aro de neón. */
export function Paso ({ n, color }: { n: number, color: ColorNeon }) {
  return (
    <Box
      sx={{
        width: 46,
        height: 46,
        borderRadius: '50%',
        display: 'grid',
        placeItems: 'center',
        fontWeight: 900,
        fontSize: 20,
        flexShrink: 0,
        border: `1px solid ${hexA(NEON[color], 0.55)}`,
        background: hexA(NEON[color], 0.1),
        boxShadow: `0 0 22px -8px ${hexA(NEON[color], 0.9)}, inset 0 0 18px -10px ${hexA(NEON[color], 1)}`,
        ...textoNeon(color)
      }}
    >
      {n}
    </Box>
  )
}

/** La etiqueta chica de arriba del título grande. */
export function Kicker ({ children }: { children: React.ReactNode }) {
  return (
    <Box
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 1,
        px: 1.6,
        py: 0.6,
        mb: 3,
        borderRadius: 999,
        fontSize: 12.5,
        fontWeight: 700,
        letterSpacing: '.08em',
        textTransform: 'uppercase',
        color: NEON.cian,
        border: `1px solid ${hexA(NEON.cian, 0.35)}`,
        background: hexA(NEON.cian, 0.07)
      }}
    >
      <Box
        component="span"
        sx={{
          width: 7,
          height: 7,
          borderRadius: '50%',
          background: NEON.verde,
          boxShadow: `0 0 10px ${NEON.verde}`,
          animation: 'ciberPulso 2.4s ease-in-out infinite'
        }}
      />
      {children}
    </Box>
  )
}
