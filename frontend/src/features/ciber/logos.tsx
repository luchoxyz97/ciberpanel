import { Box } from '@mui/material'

/**
 * Los logos de los sistemas.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ SON SVG ESCRITOS ACÁ Y NO IMÁGENES
 * ------------------------------------------------------------------------
 *
 * Porque son la pieza que el cliente mira para decidir, y eso pide dos cosas
 * que un PNG no da:
 *
 *   1. NITIDEZ a cualquier tamaño. La tarjeta del sistema elegido crece; en un
 *      teléfono con pantalla densa, un PNG de 48 px se ve borroso justo en lo
 *      único que hay que reconocer de un vistazo.
 *   2. COLOR HEREDADO. El logo del sistema seleccionado se tiñe con el neón de
 *      la tarjeta y el de los demás queda apagado. Con `currentColor` eso es
 *      una propiedad de CSS; con imágenes serían dos archivos por sistema.
 *
 * Y no se bajan de ningún lado: son cuatro formas geométricas, pesan menos que
 * la petición que haría falta para traerlas, y no hay licencia que revisar.
 *
 * ------------------------------------------------------------------------
 * EL LOGO DE LA PLANTILLA GANA
 * ------------------------------------------------------------------------
 *
 * `os_templates.logo_url` existe y se edita desde el panel. Si está cargado se
 * usa ése: quien agrega una distribución que acá no está no tiene que tocar
 * código para que se vea bien. Estos dibujos son el respaldo para las que sí
 * conocemos y para las que no.
 */

/** De qué sistema se trata, a partir del nombre y la familia de la plantilla. */
export function claseDeSistema (nombre: string, familia: string): string {
  const n = nombre.toLowerCase()
  if (familia === 'windows') return n.includes('11') ? 'windows11' : 'windows10'
  if (n.includes('ubuntu')) return 'ubuntu'
  if (n.includes('mint')) return 'mint'
  if (n.includes('debian') || n.includes('kali')) return 'debian'
  if (n.includes('alma') || n.includes('rocky') || n.includes('fedora') || n.includes('centos')) return 'sombrero'
  if (n.includes('arch')) return 'arch'
  return 'linux'
}

/**
 * El logo de Windows 11: cuatro cuadrados parejos.
 *
 * Windows 10 es el MISMO logo pero en perspectiva --- las cuatro piezas se
 * inclinan como una bandera al viento ---, y ésa es la única diferencia visible
 * entre las dos versiones. Vale la pena distinguirlas: en esta pantalla las dos
 * están una al lado de la otra, y si el dibujo fuera igual habría que leer el
 * texto para saber cuál es cuál.
 */
function Windows11 () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" fill="currentColor" aria-hidden>
      <rect x="2" y="2" width="20" height="20" rx="1.5" />
      <rect x="26" y="2" width="20" height="20" rx="1.5" />
      <rect x="2" y="26" width="20" height="20" rx="1.5" />
      <rect x="26" y="26" width="20" height="20" rx="1.5" />
    </svg>
  )
}

function Windows10 () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" fill="currentColor" aria-hidden>
      <polygon points="0,7.6 21.6,4.5 21.6,22.9 0,22.9" />
      <polygon points="24.2,4.1 48,0.8 48,22.8 24.2,22.8" />
      <polygon points="0,25.1 21.6,25.1 21.6,43.5 0,40.4" />
      <polygon points="24.2,25.1 48,25.1 48,47.2 24.2,43.9" />
    </svg>
  )
}

/**
 * La espiral de Debian.
 *
 * Es un trazo abierto que se enrolla hacia adentro, con la boca arriba a la
 * derecha. Va con `stroke` y no con `fill` porque eso es exactamente lo que es:
 * una línea de grosor constante, y dibujarla como relleno obligaría a describir
 * los dos bordes de la misma curva.
 */
function Debian () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" fill="none" aria-hidden
      stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round">
      {/*
        UN SOLO TRAZO CONTINUO, y no tres arcos sueltos.

        La primera versión los dibujaba por separado y el resultado eran tres
        anillos concéntricos con un punto en el medio: a 48 px se leía como una
        diana, no como la espiral. Encadenados en un único `path` --- cada arco
        arranca donde termina el anterior y va con el barrido invertido --- la
        línea se enrosca hacia adentro, que es lo que hace el logo.
      */}
      <path d="M35 12.6
               A15.5 15.5 0 1 0 39.2 26.2
               A10.6 10.6 0 1 1 24.6 32.6
               A6.2 6.2 0 1 0 31 25.4" />
    </svg>
  )
}

/**
 * El círculo de amigos de Ubuntu: tres puntos a 120° unidos por tres arcos.
 *
 * Las posiciones salen de la trigonometría y no de números copiados: el radio y
 * los ángulos están escritos, así que mover el logo es cambiar una constante y
 * no rehacer seis coordenadas a mano.
 */
function Ubuntu () {
  const c = 24
  const r = 13
  const angulos = [0, 120, 240]
  const punto = (g: number, radio = r) => {
    const rad = (g * Math.PI) / 180
    return [c + radio * Math.cos(rad), c + radio * Math.sin(rad)] as const
  }
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden>
      {/* Los arcos: cada uno va del borde de un punto al del siguiente, con un
          hueco de 26° a cada lado para que el punto no lo pise. */}
      {angulos.map((g) => {
        const [x1, y1] = punto(g + 26)
        const [x2, y2] = punto(g + 94)
        return (
          <path
            key={`arco-${g}`}
            d={`M${x1.toFixed(2)} ${y1.toFixed(2)} A${r} ${r} 0 0 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`}
            fill="none"
            stroke="currentColor"
            strokeWidth="4.4"
            strokeLinecap="round"
          />
        )
      })}
      {angulos.map((g) => {
        const [x, y] = punto(g)
        return <circle key={`punto-${g}`} cx={x.toFixed(2)} cy={y.toFixed(2)} r="5.6" fill="currentColor" />
      })}
    </svg>
  )
}

/** Linux Mint: la «cinta» de la ele y la eme, adentro de su marco. */
function Mint () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden>
      <rect x="3" y="8" width="42" height="32" rx="4" fill="none" stroke="currentColor" strokeWidth="3.4" />
      <path
        d="M12 32V20.5c0-2.2 1.8-4 4-4s4 1.8 4 4V32M20 24c0-2.2 1.8-4 4-4s4 1.8 4 4v8M28 24c0-2.2 1.8-4 4-4s4 1.8 4 4v8"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** La familia del sombrero: Alma, Rocky, Fedora, CentOS. */
function Sombrero () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden>
      <path d="M14 27c0-8 4.5-13 10-13s10 5 10 13" fill="none" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" />
      <path d="M5 30c6 4 12 6 19 6s13-2 19-6c0 4-8 8-19 8S5 34 5 30Z" fill="currentColor" />
    </svg>
  )
}

/**
 * Arch: la montaña.
 *
 * Un triángulo con una V recortada en la base, que es lo que hace reconocible
 * al logo de Arch y lo único que sobrevive a veinte píxeles. El original lleva
 * además un degradé, una muesca fina en la cima y una sombra; las tres se
 * pierden a este tamaño y sólo agregan bordes que comprimen mal.
 *
 * Se dibuja con rectas y no con curvas a propósito: es una forma que hay que
 * poder leer —y corregir— sin abrir un editor.
 */
function Arch () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden>
      <path d="M24 7 41 41H29.5L24 31l-5.5 10H7Z" fill="currentColor" />
    </svg>
  )
}

/** Cuando no sabemos cuál es: un chip, que es lo que hay abajo de todo esto. */
function Generico () {
  return (
    <svg viewBox="0 0 48 48" width="100%" height="100%" aria-hidden
      fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round">
      <rect x="13" y="13" width="22" height="22" rx="3" />
      <rect x="20" y="20" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />
      <path d="M19 13V7M29 13V7M19 41v-6M29 41v-6M13 19H7M13 29H7M41 19h-6M41 29h-6" />
    </svg>
  )
}

const DIBUJOS: Record<string, () => JSX.Element> = {
  windows11: Windows11,
  windows10: Windows10,
  debian: Debian,
  ubuntu: Ubuntu,
  mint: Mint,
  sombrero: Sombrero,
  arch: Arch,
  linux: Generico
}

/**
 * El logo de un sistema, del tamaño que se le pida.
 *
 * El color lo pone quien lo usa, con `color` en el contenedor: adentro todo es
 * `currentColor`.
 */
export function LogoDeSistema ({ nombre, familia, logo, tamano = 48 }: {
  nombre: string
  familia: string
  logo?: string | null
  tamano?: number
}) {
  const Dibujo = DIBUJOS[claseDeSistema(nombre, familia)] || Generico
  return (
    <Box sx={{ width: tamano, height: tamano, display: 'flex', flexShrink: 0 }}>
      {logo
        ? <Box component="img" src={logo} alt="" sx={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        : <Dibujo />}
    </Box>
  )
}
