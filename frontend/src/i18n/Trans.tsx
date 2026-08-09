import { cloneElement, Fragment, type ReactElement, type ReactNode } from 'react'
import { useT, type Vars } from './t'

/**
 * Párrafos con markup adentro.
 *
 *   <Trans k="admin.plans.priceNotice" c={{ b: <b /> }} />
 *   <Trans k="auth.suspended.contact" v={{ email }} c={{ a: <Link href={...} /> }} />
 *
 * Y en el catálogo:
 *
 *   "admin.plans.priceNotice": "Cambiar el precio <b>no</b> altera lo que pagan
 *                               las VMs que ya existen."
 *
 * ------------------------------------------------------------------------
 * NUNCA `dangerouslySetInnerHTML`
 * ------------------------------------------------------------------------
 *
 * Esa es la propiedad que hace que todo esto sea seguro. Los textos se pueden
 * pisar desde el panel y el endpoint que los sirve es **público**, así que un
 * override roto —o malicioso— llega a cualquiera, incluso sin sesión. Como acá
 * se construyen elementos de React, un `<script>` metido en un valor de la base
 * se renderiza como texto literal y no pasa nada.
 *
 * ------------------------------------------------------------------------
 * SIN ANIDAMIENTO, A PROPÓSITO
 * ------------------------------------------------------------------------
 *
 * Una sola pasada de regex, etiquetas hermanas. Los cuatro párrafos reales del
 * panel son `<b>` sueltos y un enlace con una variable adentro; si alguno
 * necesitara anidar, se parte en dos claves. Soportar anidamiento pediría un
 * parser de verdad, y un parser de verdad tiene casos de borde — que es
 * exactamente lo que no se quiere en el camino que pinta la pantalla de login.
 *
 * Es **total**: etiqueta desbalanceada, tag sin componente o clave faltante
 * devuelven el texto crudo. Un párrafo feo nunca puede tumbar una pantalla.
 */

interface TransProps {
  /** La clave del catálogo. */
  k: string
  /** Variables de interpolación. */
  v?: Vars
  /** Mapa de etiqueta → elemento. `{ b: <b />, a: <Link href="..." /> }` */
  c?: Record<string, ReactElement>
}

const RE_TAG = /<(\w+)>([\s\S]*?)<\/\1>/g

export function Trans ({ k, v, c }: TransProps) {
  const t = useT()
  const texto = t(k, v)

  if (!c || !Object.keys(c).length) return <>{texto}</>

  const partes: ReactNode[] = []
  let ultimo = 0
  let i = 0

  for (const m of texto.matchAll(RE_TAG)) {
    const [completo, tag, contenido] = m
    const inicio = m.index ?? 0

    if (inicio > ultimo) partes.push(texto.slice(ultimo, inicio))

    const elemento = c[tag]
    if (elemento) {
      partes.push(cloneElement(elemento, { key: `t${i++}` }, contenido))
    } else {
      // Etiqueta sin componente asociado: se muestra el contenido sin formato.
      // Mejor un texto plano que un hueco.
      partes.push(<Fragment key={`t${i++}`}>{contenido}</Fragment>)
    }

    ultimo = inicio + completo.length
  }

  if (ultimo < texto.length) partes.push(texto.slice(ultimo))

  return <>{partes}</>
}
