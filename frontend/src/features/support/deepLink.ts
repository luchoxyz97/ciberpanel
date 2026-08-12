/**
 * El enlace que abre el alta de ticket con el formulario ya cargado.
 *
 * ARCHIVO APARTE Y SIN UN SOLO IMPORT DE REACT NI DE MUI, A PROPÓSITO.
 *
 * `App.tsx` separa los chunks por el `import()` de cada página. Si `TopUpPage`
 * importara algo de `SupportListPage` —o de cualquier módulo que arrastre MUI—
 * los dos chunks se fusionarían, y `/creditos` empezaría a bajar la pantalla de
 * soporte entera para dibujar un botón. Esto es sólo construcción de strings:
 * el bundler lo hoistea a un chunk compartido o lo duplica en unos bytes, y en
 * los dos casos es inocuo.
 *
 * Los nombres de los parámetros viven acá y no repetidos en las dos pantallas:
 * quien los escribe y quien los lee tienen que poder cambiar juntos.
 */

export const PARAMS = {
  nuevo: 'nuevo',
  categoria: 'categoria',
  asunto: 'asunto',
  cuerpo: 'cuerpo'
} as const

/** `support_tickets.subject` es varchar(160): cortar acá evita un 400 al enviar. */
const MAX_ASUNTO = 160
const MAX_CUERPO = 4000

export function linkNuevoTicket (
  { categoria, asunto, cuerpo }: { categoria?: string, asunto?: string, cuerpo?: string }
): string {
  const p = new URLSearchParams({ [PARAMS.nuevo]: '1' })
  if (categoria) p.set(PARAMS.categoria, categoria)
  if (asunto) p.set(PARAMS.asunto, asunto.slice(0, MAX_ASUNTO))
  if (cuerpo) p.set(PARAMS.cuerpo, cuerpo.slice(0, MAX_CUERPO))
  return `/soporte?${p.toString()}`
}

/**
 * El mismo pedido, pero por correo.
 *
 * Va como `mailto:` y no por la API: sin pasarela puede no haber SMTP tampoco, y
 * este camino no depende de nada nuestro. El `Reply-To` queda bien por
 * construcción, porque lo manda el cliente de correo de la persona.
 */
export function mailtoRecarga (
  { email, asunto, cuerpo }: { email: string, asunto: string, cuerpo: string }
): string {
  const qs = new URLSearchParams({ subject: asunto, body: cuerpo })
  // `URLSearchParams` codifica el espacio como `+`, que en el cuerpo de un
  // mailto se ve literalmente como un `+` en varios clientes. %20 es lo correcto.
  return `mailto:${email}?${qs.toString().replace(/\+/g, '%20')}`
}
