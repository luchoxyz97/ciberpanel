/**
 * El error que devuelve la API, con su `code` estable.
 *
 * Vive en su propio módulo y no dentro de `client.ts` para no armar un ciclo:
 * el cliente HTTP necesita al `QueryClient` (para vaciar la caché cuando expulsa
 * una sesión) y el `QueryClient` necesita esta clase (para no reintentar los
 * 4xx). Con la clase acá, los dos dependen de un tercero y de nadie más.
 *
 * `code` es lo que se mira para decidir, nunca el mensaje: `ACCOUNT_SUSPENDED`
 * cierra la sesión y `FORBIDDEN` no, y esa diferencia no puede depender de cómo
 * esté redactado un texto.
 */
export class ApiError extends Error {
  code: string
  status: number
  details: unknown
  constructor (status: number, code: string, message: string, details?: unknown) {
    super(message)
    this.status = status
    this.code = code
    this.details = details
  }
}
