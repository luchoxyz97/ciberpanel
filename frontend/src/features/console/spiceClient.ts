import { SpiceMainConn, sendCtrlAltDel } from '../../vendor/spice-html5/main.js'
import * as Messages from '../../vendor/spice-html5/spicemsg.js'
import { Constants } from '../../vendor/spice-html5/enums.js'

/**
 * Envoltorio del cliente de consola.
 *
 * La biblioteca vendorizada **no se toca** (ver `vendor/spice-html5/README.md`:
 * la LGPL obliga a publicar los cambios y a dejarla reemplazable, y la forma más
 * barata de cumplir las dos es no modificarla). Todo lo que el panel necesita
 * encima vive acá.
 *
 * Lo que agrega este archivo sobre la biblioteca:
 *
 * - **Mandar una tecla por su scancode.** La biblioteca escucha eventos del
 *   teclado físico; el teclado en pantalla del panel no genera eventos, arma la
 *   pulsación a mano.
 * - **Silencio al conectar.** El `<audio>` que crea la biblioteca lleva
 *   `autoplay`, y ningún navegador deja que eso suene sin un gesto del usuario.
 *   En vez de pelear con la política, se arranca en silencio y el botón de
 *   sonido —que **es** el gesto— lo habilita.
 * - **Redimensionar con las medidas del panel.** El `resize_helper` de la
 *   biblioteca calcula el alto como `window.innerHeight - 20`, que es la altura
 *   de SU página de ejemplo. Acá arriba hay una barra de herramientas y abajo
 *   puede haber un teclado en pantalla, así que las medidas las pone el panel.
 */

export interface OpcionesDeConexion {
  uri: string
  /** El `id` del div de montaje: la biblioteca cuelga ahí el canvas y el audio. */
  mountId: string
  onConnected: () => void
  onDisconnected: (limpio: boolean) => void
  onError: (mensaje: string) => void
  /** Se llama cuando el agente del huésped responde: recién ahí se puede redimensionar. */
  onAgent: () => void
}

/** El release se marca poniendo el bit alto del scancode. */
function scancodeDeSoltar (scancode: number): number {
  return scancode | (scancode < 0x100 ? 0x80 : 0x8000)
}

export class ConsolaRemota {
  private sc: any = null
  private mountId: string
  private agente = false

  constructor (private opciones: OpcionesDeConexion) {
    this.mountId = opciones.mountId
  }

  connect () {
    this.sc = new SpiceMainConn({
      uri: this.opciones.uri,
      screen_id: this.mountId,
      onsuccess: () => {
        this.silenciarAlConectar()
        this.opciones.onConnected()
      },
      onagent: () => {
        this.agente = true
        this.opciones.onAgent()
      },
      onerror: (e: unknown) => {
        const mensaje = e && typeof e === 'object' && 'message' in e ? String((e as Error).message) : String(e)
        this.opciones.onError(mensaje)
      }
    })
  }

  stop () {
    try { this.sc?.stop() } catch { /* ya cerrada */ }
    this.sc = null
    this.agente = false
  }

  /** True cuando el agente del huésped contestó: sin él no hay cambio de resolución. */
  get tieneAgente () { return this.agente }

  get listo () { return this.sc?.inputs?.state === 'ready' }

  // --- Teclado --------------------------------------------------------------

  /**
   * Manda una tecla por su scancode, sin pasar por un evento del navegador.
   *
   * Es lo mismo que hace `sendCtrlAltDel` adentro de la biblioteca: construir el
   * mensaje y ponerle el código a mano.
   */
  sendKeyScancode (scancode: number, down: boolean) {
    if (!this.listo) return
    const mensaje: any = down ? new Messages.SpiceMsgcKeyDown() : new Messages.SpiceMsgcKeyUp()
    mensaje.code = down ? scancode : scancodeDeSoltar(scancode)

    const sobre = new Messages.SpiceMiniData()
    sobre.build_msg(
      down ? Constants.SPICE_MSGC_INPUTS_KEY_DOWN : Constants.SPICE_MSGC_INPUTS_KEY_UP,
      mensaje
    )
    this.sc.inputs.send_msg(sobre)
  }

  sendCtrlAltDel () {
    if (this.sc) sendCtrlAltDel(this.sc)
  }

  // --- Resolución -----------------------------------------------------------

  /**
   * Le pide al huésped que se ponga en `ancho x alto`.
   *
   * Solo llega si adentro de la VM corre el agente de escritorio: el pedido viaja
   * por el canal del agente. Sin él no falla, simplemente no pasa nada, y por eso
   * la pantalla avisa cuando `tieneAgente` es false.
   */
  resize (ancho: number, alto: number) {
    if (!this.sc || !this.agente) return
    // Se redondea a múltiplos de 8: varios drivers de video rechazan anchos que
    // no lo sean y se quedan con la resolución anterior sin decir nada.
    const w = Math.max(640, Math.floor(ancho / 8) * 8)
    const h = Math.max(480, Math.floor(alto / 8) * 8)
    this.sc.resize_window(0, w, h, 32, 0, 0)
  }

  // --- Audio ----------------------------------------------------------------

  /** El `<audio>` que la biblioteca cuelga del contenedor, si ya lo creó. */
  private get elementoDeAudio (): HTMLAudioElement | null {
    return document.getElementById(this.mountId)?.querySelector('audio') || null
  }

  /**
   * Deja el audio en silencio en cuanto aparece.
   *
   * El canal de sonido se negocia después de conectar, así que el elemento puede
   * no existir todavía: se observa el contenedor en vez de sondearlo con un
   * temporizador. Sin esto, en los navegadores que SÍ permiten autoplay el
   * sonido arrancaría sin que nadie lo pidiera, que es peor que el silencio.
   */
  private silenciarAlConectar () {
    const contenedor = document.getElementById(this.mountId)
    if (!contenedor) return

    const silenciar = () => {
      const audio = this.elementoDeAudio
      if (audio) { audio.muted = true; return true }
      return false
    }
    if (silenciar()) return

    const observador = new MutationObserver(() => { if (silenciar()) observador.disconnect() })
    observador.observe(contenedor, { childList: true })
    // Que no quede observando para siempre si el canal de sonido nunca llega.
    window.setTimeout(() => observador.disconnect(), 30_000)
  }

  /** Devuelve si quedó sonando. `false` también cuando todavía no hay canal de audio. */
  async setSonido (encendido: boolean): Promise<boolean> {
    const audio = this.elementoDeAudio
    if (!audio) return false
    audio.muted = !encendido
    if (encendido) {
      // `play()` acá adentro es lo que aprovecha el gesto del usuario: la
      // política de autoplay mira quién originó la llamada.
      try { await audio.play() } catch { return false }
    }
    return encendido
  }

  get hayAudio () { return Boolean(this.elementoDeAudio) }
}
