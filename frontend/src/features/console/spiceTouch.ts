/**
 * Gestos táctiles sobre la consola.
 *
 * ---------------------------------------------------------------------------
 * POR QUÉ HACE FALTA
 * ---------------------------------------------------------------------------
 *
 * La consola escucha eventos de **mouse**. Un teléfono manda eventos de
 * **toque**, y el navegador los traduce a mouse solo en parte: sintetiza un clic
 * donde tocaste, pero no hay clic derecho, no hay rueda, y arrastrar mueve la
 * página en vez de mover el puntero.
 *
 * El resultado sin esto es una consola que en un teléfono deja hacer clics y
 * nada más. Y este panel se administra desde el teléfono.
 *
 * ---------------------------------------------------------------------------
 * QUÉ SE ELIGIÓ, Y QUÉ SE DESCARTÓ
 * ---------------------------------------------------------------------------
 *
 * Un dedo mueve el PUNTERO y no la vista. Es lo contrario de lo que hace una
 * página web, y es lo correcto acá: adentro hay un escritorio, y lo que uno
 * quiere hacer con el dedo es apuntar. Desplazar la vista queda en dos dedos,
 * que es el gesto que ya se usa para eso en cualquier mapa.
 *
 * El clic derecho es **mantener apretado** y no un botón en la barra: un botón
 * obliga a apuntar primero, ir a la barra, y volver — y para cuando volviste el
 * puntero se movió.
 */

export interface Vista {
  /** Escala aplicada al lienzo (1 = tamaño real). */
  escala: number
  /** Desplazamiento en píxeles de pantalla. */
  x: number
  y: number
}

export interface OpcionesTactiles {
  /** El elemento que recibe los toques (el marco, no el lienzo). */
  viewport: HTMLElement
  /** El lienzo que se transforma. */
  lienzo: HTMLElement
  /** Estado actual de la vista; se lee y se escribe. */
  getVista: () => Vista
  setVista: (v: Vista) => void
  /** Manda un evento de mouse sintético al lienzo, en coordenadas del lienzo. */
  emitir: (tipo: 'mousemove' | 'mousedown' | 'mouseup' | 'contextmenu', x: number, y: number, boton: number) => void
  /** Doble toque: rehacer el encuadre elegido. Sin esto el doble toque no sabría cuál es. */
  alDobleToque?: () => void
  /** Manda una muesca de rueda al huésped. Positivo baja, negativo sube. */
  rueda?: (deltaY: number) => void
}

/** Cuánto puede moverse un dedo y seguir contando como toque y no como arrastre. */
const TOLERANCIA_PX = 10

/** Cuánto hay que sostener para que sea clic derecho. */
const SOSTENIDO_MS = 500

/** Dos toques dentro de esta ventana son un doble toque. */
const DOBLE_TOQUE_MS = 300

const LIMITE_ESCALA = { min: 0.25, max: 4 }

/** Cuántos píxeles de dedo valen una muesca de rueda. */
const PASO_DE_RUEDA_PX = 28

/** Lo que manda una muesca. Es el valor que usa un mouse común en un navegador. */
const MUESCA = 100

const distancia = (a: Touch, b: Touch) =>
  Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)

const centro = (a: Touch, b: Touch) => ({
  x: (a.clientX + b.clientX) / 2,
  y: (a.clientY + b.clientY) / 2
})

/**
 * Instala los gestos y devuelve la función que los desinstala.
 */
export function instalarGestos (o: OpcionesTactiles): () => void {
  let inicio: { x: number, y: number, t: number } | null = null
  let movido = false
  let temporizadorSostenido: number | null = null
  let ultimoToqueFin = 0
  let pellizco: { distancia: number, escala: number, centro: { x: number, y: number } } | null = null
  let arrastreDeVista: { x: number, y: number, vx: number, vy: number } | null = null
  /** Píxeles de dedo todavía no convertidos en muescas de rueda. */
  let acumuladoDeRueda = 0

  /** Pantalla → coordenadas del lienzo, deshaciendo la transformación. */
  function aLienzo (clientX: number, clientY: number) {
    const marco = o.viewport.getBoundingClientRect()
    const v = o.getVista()
    return {
      x: (clientX - marco.left - v.x) / v.escala,
      y: (clientY - marco.top - v.y) / v.escala
    }
  }

  function cancelarSostenido () {
    if (temporizadorSostenido != null) {
      window.clearTimeout(temporizadorSostenido)
      temporizadorSostenido = null
    }
  }

  function onTouchStart (e: TouchEvent) {
    if (e.touches.length === 2) {
      cancelarSostenido()
      inicio = null
      const v = o.getVista()
      pellizco = {
        distancia: distancia(e.touches[0], e.touches[1]),
        escala: v.escala,
        centro: centro(e.touches[0], e.touches[1])
      }
      arrastreDeVista = { ...centro(e.touches[0], e.touches[1]), vx: v.x, vy: v.y }
      e.preventDefault()
      return
    }

    if (e.touches.length !== 1) return
    const t = e.touches[0]
    inicio = { x: t.clientX, y: t.clientY, t: Date.now() }
    movido = false

    // El puntero se lleva al dedo ANTES de cualquier clic: si no, el clic cae
    // donde estaba el puntero de antes, que en un escritorio remoto es en
    // cualquier lado.
    const p = aLienzo(t.clientX, t.clientY)
    o.emitir('mousemove', p.x, p.y, 0)

    temporizadorSostenido = window.setTimeout(() => {
      if (movido || !inicio) return
      const q = aLienzo(inicio.x, inicio.y)
      o.emitir('mousedown', q.x, q.y, 2)
      o.emitir('mouseup', q.x, q.y, 2)
      // Se marca como consumido para que al levantar el dedo no salga además un
      // clic izquierdo.
      inicio = null
      // Una vibración corta es la única forma de avisar que el clic derecho ya
      // salió: en una pantalla táctil no hay cursor que cambie de forma.
      navigator.vibrate?.(15)
    }, SOSTENIDO_MS)

    e.preventDefault()
  }

  function onTouchMove (e: TouchEvent) {
    if (pellizco && e.touches.length === 2) {
      const d = distancia(e.touches[0], e.touches[1])
      const c = centro(e.touches[0], e.touches[1])
      const escala = Math.min(
        LIMITE_ESCALA.max,
        Math.max(LIMITE_ESCALA.min, pellizco.escala * (d / pellizco.distancia))
      )
      const v = o.getVista()
      // El punto entre los dedos tiene que quedarse quieto mientras se acerca:
      // sin esto el zoom "se va" hacia una esquina y hay que reencuadrar a mano.
      const marco = o.viewport.getBoundingClientRect()
      const anclaX = pellizco.centro.x - marco.left
      const anclaY = pellizco.centro.y - marco.top
      const k = escala / v.escala

      /*
        CADA EJE HACE LO QUE SIRVE EN ESE EJE.

        Dos dedos no significan una sola cosa: significan «mover», y lo que hay
        para mover depende de si el escritorio se sale del marco o no.

        - Si se sale, arrastrar corre la VISTA. Es lo que hace falta con el
          encuadre a lo alto, donde el escritorio se sale por los costados.
        - Si NO se sale, no hay nada que correr, y ahi arrastrar manda RUEDA al
          huesped: es el gesto con el que uno hace scroll en cualquier lado.

        Antes el eje vertical siempre corria la vista, asi que en el unico caso
        que importa -- una pagina larga adentro de la VM -- el gesto no hacia
        nada visible y no habia forma de hacer scroll desde el telefono.
      */
      const caja = o.lienzo.getBoundingClientRect()
      const desbordaX = caja.width > marco.width + 1
      const desbordaY = caja.height > marco.height + 1
      const dx = c.x - pellizco.centro.x
      const dy = c.y - pellizco.centro.y

      o.setVista({
        escala,
        x: anclaX - (anclaX - v.x) * k + (desbordaX ? dx : 0),
        y: anclaY - (anclaY - v.y) * k + (desbordaY ? dy : 0)
      })

      if (!desbordaY && o.rueda) {
        acumuladoDeRueda += dy
        while (Math.abs(acumuladoDeRueda) >= PASO_DE_RUEDA_PX) {
          const signo = Math.sign(acumuladoDeRueda)
          // Los dedos bajan, el contenido sube: es el sentido natural, el mismo
          // que tiene desplazar una hoja de papel con la mano.
          o.rueda(-signo * MUESCA)
          acumuladoDeRueda -= signo * PASO_DE_RUEDA_PX
        }
      }

      pellizco = { distancia: d, escala, centro: c }
      if (arrastreDeVista) arrastreDeVista = null
      e.preventDefault()
      return
    }

    if (!inicio || e.touches.length !== 1) return
    const t = e.touches[0]
    if (!movido && Math.hypot(t.clientX - inicio.x, t.clientY - inicio.y) > TOLERANCIA_PX) {
      movido = true
      cancelarSostenido()
    }
    if (movido) {
      const p = aLienzo(t.clientX, t.clientY)
      o.emitir('mousemove', p.x, p.y, 0)
    }
    e.preventDefault()
  }

  function onTouchEnd (e: TouchEvent) {
    cancelarSostenido()

    if (pellizco && e.touches.length < 2) {
      pellizco = null
      arrastreDeVista = null
      acumuladoDeRueda = 0
      return
    }

    if (!inicio) return
    const ahora = Date.now()

    if (!movido) {
      const p = aLienzo(inicio.x, inicio.y)
      if (ahora - ultimoToqueFin < DOBLE_TOQUE_MS) {
        // Doble toque: rehacer el encuadre. No se manda clic, porque el primero
        // de los dos ya salió y un tercero sería un doble clic no pedido.
        if (o.alDobleToque) o.alDobleToque()
        else o.setVista({ escala: 1, x: 0, y: 0 })
      } else {
        o.emitir('mousedown', p.x, p.y, 0)
        o.emitir('mouseup', p.x, p.y, 0)
      }
      ultimoToqueFin = ahora
    }

    inicio = null
    movido = false
  }

  const opts = { passive: false } as const
  o.viewport.addEventListener('touchstart', onTouchStart, opts)
  o.viewport.addEventListener('touchmove', onTouchMove, opts)
  o.viewport.addEventListener('touchend', onTouchEnd, opts)
  o.viewport.addEventListener('touchcancel', onTouchEnd, opts)

  return () => {
    cancelarSostenido()
    o.viewport.removeEventListener('touchstart', onTouchStart)
    o.viewport.removeEventListener('touchmove', onTouchMove)
    o.viewport.removeEventListener('touchend', onTouchEnd)
    o.viewport.removeEventListener('touchcancel', onTouchEnd)
  }
}

/** Aplica la vista al lienzo. Se separa para poder probarla y para no repetirla. */
export function aplicarVista (lienzo: HTMLElement, v: Vista) {
  lienzo.style.transformOrigin = '0 0'
  lienzo.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.escala})`
}

/**
 * La escala que hace entrar `contenido` dentro de `marco`, sin agrandar de más.
 *
 * Nunca pasa de 1: agrandar el lienzo por encima de su tamaño real no muestra
 * más información, solo lo deja borroso.
 */
export function escalaParaEntrar (
  marco: { ancho: number, alto: number },
  contenido: { ancho: number, alto: number }
): number {
  if (!contenido.ancho || !contenido.alto) return 1
  return Math.min(1, marco.ancho / contenido.ancho, marco.alto / contenido.alto)
}

/**
 * Cómo se encuadra el escritorio dentro del marco.
 *
 * En una computadora alcanza con `ajustar`: la ventana es grande y al huésped se
 * le pide la resolución de la ventana, así que entra entero y ocupa todo.
 *
 * En un teléfono no. Un escritorio de 16:9 dentro de una pantalla vertical entra
 * entero ocupando una FRANJA en el medio, con dos zonas negras enormes arriba y
 * abajo: se ve todo y no se lee nada. Por eso hay dos encuadres más, que es lo
 * que hacen las aplicaciones de escritorio remoto del teléfono:
 *
 * - `alto`: el escritorio ocupa todo el alto y se sale por los costados. Se
 *   arrastra con dos dedos para ver el resto. Es el modo cómodo en vertical.
 * - `ancho`: ocupa todo el ancho, alineado arriba. En horizontal suele ser el
 *   que deja el escritorio a tamaño casi natural.
 *
 * Los tres se recalculan solos cuando cambia algo de tamaño -- el teclado en
 * pantalla, el giro del teléfono, la resolución del huésped -- así que elegir uno
 * es una preferencia, no un ajuste que haya que rehacer a cada rato.
 */
export type Encuadre = 'ajustar' | 'alto' | 'ancho'

/** El orden en el que los cicla el botón. */
export const ENCUADRES: Encuadre[] = ['ajustar', 'alto', 'ancho']

export function siguienteEncuadre (actual: Encuadre): Encuadre {
  const i = ENCUADRES.indexOf(actual)
  return ENCUADRES[(i + 1) % ENCUADRES.length]
}

/**
 * La vista que corresponde a un encuadre.
 *
 * `ajustar` nunca agranda -- pasar de 1 no muestra más información, solo deja el
 * escritorio borroso --, pero `alto` y `ancho` SÍ: ahí el objetivo es justamente
 * llenar la pantalla del teléfono, y sin agrandar no la llenarían nunca.
 *
 * El sobrante se reparte distinto en cada eje y no es un capricho: de costado se
 * centra, porque lo que importa del escritorio está en el medio; a lo alto se
 * alinea arriba, porque bajar la vista es un gesto y volver a encontrar la barra
 * de título es un problema.
 */
export function vistaPara (
  encuadre: Encuadre,
  marco: { ancho: number, alto: number },
  contenido: { ancho: number, alto: number }
): Vista {
  if (!contenido.ancho || !contenido.alto) return { escala: 1, x: 0, y: 0 }

  const escala = encuadre === 'ajustar'
    ? escalaParaEntrar(marco, contenido)
    : Math.min(
      LIMITE_ESCALA.max,
      encuadre === 'alto' ? marco.alto / contenido.alto : marco.ancho / contenido.ancho
    )

  const sobraX = marco.ancho - contenido.ancho * escala
  const sobraY = marco.alto - contenido.alto * escala

  return {
    escala,
    x: sobraX / 2,
    y: sobraY > 0 ? sobraY / 2 : 0
  }
}
