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
  /**
   * El `id` de un div donde la biblioteca escribe SUS errores.
   *
   * Es una opción que ya tiene y que el panel estaba tirando a la basura: sin
   * ella, todo lo que el cliente tiene para decir —«no hay códec», «la fuente de
   * audio se cerró sola»— iba solo a la consola del navegador, que en un
   * teléfono no existe.
   */
  mensajesId: string
  onConnected: () => void
  onDisconnected: (limpio: boolean) => void
  onError: (mensaje: string) => void
  /** Se llama cuando el agente del huésped responde: recién ahí se puede redimensionar. */
  onAgent: () => void
  /**
   * El navegador rechazó reproducir el audio.
   *
   * Existe porque el caso pasa fuera de todo clic: el sonido se enciende con la
   * VM en silencio, y el `play()` de verdad ocurre minutos después, cuando la
   * máquina emite algo. Ahí ya no hay gesto del usuario y Firefox lo bloquea.
   * Sin avisar, eso es silencio sin ninguna explicación — que es exactamente
   * como se reportó el bug.
   */
  onSonidoBloqueado: () => void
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
      message_id: this.opciones.mensajesId,
      onsuccess: () => {
        this.vigilarAudio()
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
    this.observador?.disconnect()
    this.observador = null
    this.sonidoDeseado = false
    this.ultimoAudio = null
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

  /**
   * EL ELEMENTO DE AUDIO NO EXISTE HASTA QUE EL HUESPED EMITE SONIDO.
   *
   * Es la pieza que hay que entender para que esto tenga sentido. El cliente crea
   * el `<audio>` al recibir un `PLAYBACK_START`, o sea cuando la VM **empieza a
   * reproducir algo**, y lo destruye en el `PLAYBACK_STOP`. Entre sonido y
   * sonido no hay elemento.
   *
   * La primera version preguntaba si el elemento existía para decidir si se podía
   * encender el sonido, y eso era imposible de acertar: en una máquina en
   * silencio -- que es como está siempre antes de que uno la use -- no hay
   * elemento, así que el botón fallaba SIEMPRE y decía que faltaba el canal.
   * Peor: hacía pensar que la VM no tenía placa de sonido, cuando la tenía y
   * Windows la veía.
   *
   * Ahora lo que se guarda es la INTENCION, y se aplica a cada elemento que
   * aparezca. El observador se queda mirando toda la sesión, no solo el primer
   * elemento.
   */
  private sonidoDeseado = false
  private observador: MutationObserver | null = null
  /**
   * El ultimo elemento que se vio, para no repetir trabajo.
   *
   * El observador mira `childList` del contenedor, y con `streaming all` el
   * cliente **crea y destruye elementos `<video>` ahi adentro todo el tiempo**
   * para las zonas que manda como video. O sea que el observador se dispara
   * decenas de veces por segundo, no solo cuando aparece el audio.
   */
  private ultimoAudio: HTMLAudioElement | null = null

  /** El `<audio>` que la biblioteca cuelga del contenedor, si en este momento hay uno. */
  private get elementoDeAudio (): HTMLAudioElement | null {
    return document.getElementById(this.mountId)?.querySelector('audio') || null
  }

  /**
   * Aplica la intención al elemento que haya ahora.
   *
   * Arranca en silencio y eso no es una preferencia: el elemento viene con
   * `autoplay`, y ningún navegador deja que eso suene sin un gesto del usuario.
   * Sin silenciarlo, en los navegadores que sí lo permiten el sonido arrancaría
   * sin que nadie lo pidiera.
   */
  private aplicarSonido () {
    const audio = this.elementoDeAudio
    const esNuevo = audio !== this.ultimoAudio
    this.ultimoAudio = audio
    if (!audio) return

    audio.muted = !this.sonidoDeseado
    if (!this.sonidoDeseado) return

    // Si ya está sonando, no se vuelve a pedir. Llamar `play()` sobre algo que
    // ya está reproduciendo hace que el navegador ABORTE la llamada anterior, y
    // ese rechazo llegaba acá disfrazado de bloqueo: el sonido se apagaba solo a
    // los pocos segundos de encenderlo, sin que nadie tocara nada.
    if (!audio.paused && !esNuevo) return

    // Fuera del gesto que lo pidió, pero después de él. Chrome suele aceptarlo
    // porque la activación queda pegada al documento; Firefox la exige por
    // elemento, y como el elemento se crea recién cuando la VM emite sonido,
    // ahí no hay gesto que valga.
    audio.play().catch((err: unknown) => {
      // `AbortError` es "te interrumpi otra reproduccion", no "no te dejo".
      // Confundirlos era apagar el sonido por una carrera interna.
      const nombre = err && typeof err === 'object' && 'name' in err ? String((err as Error).name) : ''
      if (nombre === 'AbortError') return

      audio.muted = true
      this.sonidoDeseado = false
      // Se avisa en vez de tragárselo: apretar el botón otra vez AHORA sí
      // funciona, porque el elemento ya existe y el clic es el gesto.
      this.opciones.onSonidoBloqueado()
    })
  }

  private vigilarAudio () {
    const contenedor = document.getElementById(this.mountId)
    if (!contenedor) return
    this.aplicarSonido()
    this.observador = new MutationObserver(() => this.aplicarSonido())
    // Toda la sesión y no 30 segundos: el elemento se crea y se destruye con
    // cada tanda de sonido, así que hay que estar mirando siempre.
    this.observador.observe(contenedor, { childList: true })
  }

  /**
   * Enciende o apaga el sonido, y dice QUE PASO.
   *
   * Sobre pedir permiso: **para REPRODUCIR audio no hay ningún permiso que
   * pedirle al navegador**. El permiso existe para el micrófono y la cámara, no
   * para la salida. Lo que hay es la política de autoplay, que exige que la
   * reproducción empiece dentro de un gesto del usuario — y eso es exactamente
   * lo que este método aprovecha al llamarse desde el clic del botón.
   */
  setSonido (encendido: boolean): 'ok' | 'apagado' | 'sin-soporte' | 'en-silencio' {
    if (encendido && !ConsolaRemota.soportaAudio()) return 'sin-soporte'

    this.sonidoDeseado = encendido
    const audio = this.elementoDeAudio

    // Sin elemento no hay nada que hacer AHORA, y tampoco es un error: la VM
    // está en silencio. Queda anotado y se aplica en cuanto suene algo.
    if (!audio) return encendido ? 'en-silencio' : 'apagado'

    audio.muted = !encendido
    if (!encendido) return 'apagado'

    /*
      NO SE ESPERA EL `play()`, y esto no es descuido.

      La promesa de `play()` resuelve cuando la reproducción EMPIEZA. Si el
      elemento todavía no tiene datos —que es exactamente lo que pasa cuando el
      audio no está llegando bien— queda **pendiente para siempre**: ni resuelve
      ni rechaza. Esperándola, este método no volvía nunca, la pantalla nunca se
      enteraba de nada y el botón se quedaba tachado como si estuviera muerto.

      El rechazo real —que el navegador no deje reproducir— llega por el mismo
      camino que cualquier otro: `onSonidoBloqueado`.
    */
    audio.play().catch((err: unknown) => {
      const nombre = err && typeof err === 'object' && 'name' in err ? String((err as Error).name) : ''
      if (nombre === 'AbortError') return
      audio.muted = true
      this.sonidoDeseado = false
      this.opciones.onSonidoBloqueado()
    })
    return 'ok'
  }

  /**
   * Si el navegador puede reproducir el audio de la consola.
   *
   * Es la misma comprobación que hace el cliente antes de anunciar la capacidad
   * de Opus, y la que decide si el servidor abre el canal.
   *
   * El caso real que esto separa: **Safari en iPhone no expone `MediaSource`**
   * (usa `ManagedMediaSource`), así que ahí no hay audio y no es culpa de la VM
   * ni del panel.
   */
  /**
   * Si el navegador puede reproducir el audio de la consola.
   *
   * Es la misma comprobación que hace el cliente antes de anunciar la capacidad
   * de Opus, y la que decide si el servidor abre el canal.
   *
   * El caso real que esto separa: **Safari en iPhone no expone `MediaSource`**
   * (usa `ManagedMediaSource`), así que ahí no hay audio y no es culpa de la VM
   * ni del panel.
   */
  static soportaAudio (): boolean {
    if (typeof window === 'undefined' || !('MediaSource' in window)) return false
    return MediaSource.isTypeSupported('audio/webm; codecs="opus"')
  }

}
