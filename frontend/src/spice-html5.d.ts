/**
 * Tipos mínimos del cliente de consola vendorizado (`src/vendor/spice-html5`).
 *
 * La biblioteca es JavaScript sin tipos y **no se toca** —la LGPL obliga a
 * publicar los cambios, así que lo más barato es no modificarla; ver su
 * README—. Se declara acá solo lo que el panel usa, igual que se hacía con el
 * cliente anterior.
 *
 * Lo que sigue es deliberadamente flojo: describir la biblioteca entera sería
 * mantener a mano una copia de su API que se desincroniza en la primera
 * actualización. Lo que sí está tipado de verdad es el envoltorio
 * (`features/console/spiceClient.ts`), que es lo que el resto del panel toca.
 */
declare module '*/vendor/spice-html5/main.js' {
  export class SpiceMainConn {
    constructor (options: {
      uri: string
      screen_id: string
      /** Div donde la biblioteca escribe sus propios errores. */
      message_id?: string
      password?: string
      onsuccess?: (m?: unknown) => void
      onerror?: (e: unknown) => void
      onagent?: (sc: unknown) => void
    })

    inputs?: { state?: string, send_msg (msg: unknown): void }
    /** Le pide al agente del huésped que cambie la resolución. */
    resize_window (flags: number, width: number, height: number, depth: number, x: number, y: number): void
    stop (): void
  }

  export function sendCtrlAltDel (sc: unknown): void
  export function resize_helper (sc: unknown): void
  export function handle_resize (): void
}

declare module '*/vendor/spice-html5/playback.js' {
  /**
   * El canal de reproducción.
   *
   * Se declara solo la clase, y solo para poder envolver su
   * `process_channel_message` desde afuera: es como el panel se entera del
   * volumen del huésped sin modificar la biblioteca (ver `spiceClient.ts`).
   */
  export class SpicePlaybackConn {
    constructor (options: unknown)
    process_channel_message (msg: unknown): boolean
  }
}

declare module '*/vendor/spice-html5/spicemsg.js' {
  export class SpiceMsgcKeyDown { code: number }
  export class SpiceMsgcKeyUp { code: number }
  export class SpiceMiniData { build_msg (type: number, msg: unknown): void }

  /**
   * El saludo de apertura de cada canal, con las capacidades que el cliente
   * anuncia. Se declara para poder agregarle una desde afuera: sin anunciar
   * SPICE_PLAYBACK_CAP_VOLUME el servidor no manda los cambios de volumen.
   */
  export class SpiceLinkMess {
    channel_type: number
    channel_caps: number[]
    to_buffer (a: ArrayBuffer, at?: number): number
  }
}

declare module '*/vendor/spice-html5/enums.js' {
  export const Constants: Record<string, number>
}

declare module '*/vendor/spice-html5/code_to_scancode.js' {
  /** `KeyboardEvent.code` → scancode AT set 1, con los prefijos `0xE0` ya aplicados. */
  export const code_to_scancode: Record<string, number>
}
