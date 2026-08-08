/**
 * Tipos minimos de noVNC 1.7. El paquete publica `./core/rfb.js` como su unico
 * export y no trae `.d.ts`, asi que se declara a mano solo lo que usa el panel.
 */
declare module '@novnc/novnc' {
  export interface RFBOptions {
    credentials?: { username?: string, password?: string, target?: string }
    shared?: boolean
    repeaterID?: string
    wsProtocols?: string[]
  }

  export default class RFB extends EventTarget {
    constructor (target: HTMLElement, url: string | WebSocket, options?: RFBOptions)

    /** Escala el framebuffer para que entre en el contenedor. */
    scaleViewport: boolean
    /** Redimensiona la sesion remota al tamano del contenedor (si el server lo soporta). */
    resizeSession: boolean
    /** Manda las pulsaciones del teclado fisico a la VM. */
    focusOnClick: boolean
    viewOnly: boolean
    background: string
    qualityLevel: number
    compressionLevel: number
    clipboardPasteFrom (text: string): void

    disconnect (): void
    focus (): void
    blur (): void
    machineReboot (): void
    machineReset (): void
    machineShutdown (): void

    sendCtrlAltDel (): void
    /** `code` es el `KeyboardEvent.code`; puede ir null para teclas sinteticas. */
    sendKey (keysym: number, code: string | null, down?: boolean): void
  }
}
