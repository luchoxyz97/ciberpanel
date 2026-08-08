import { useEffect, useState } from 'react'

/**
 * Si la ventana tiene el foco ahora mismo.
 *
 * react-query ya pausa sus intervalos cuando la **pestaña** se oculta, pero eso
 * mide `visibilityState`: dos ventanas del panel una encima de la otra están
 * las dos «visibles», y las dos siguen sondeando. El caso concreto es la
 * consola, que se abre con `window.open` sobre el detalle de la VM: mirando una
 * sola pantalla, el host recibía el doble de trabajo.
 *
 * Hay que escuchar `focus`/`blur` a mano y guardarlo en estado. Consultar
 * `document.hasFocus()` dentro del `refetchInterval` no alcanza: devolver
 * `false` corta el intervalo, y como recuperar el foco no cambia ningún estado,
 * el sondeo no se reanudaría nunca. El re-render que provoca este estado es
 * justamente lo que lo despierta.
 */
export function useWindowFocused (): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus())

  useEffect(() => {
    const alFocar = () => setFocused(true)
    const alPerder = () => setFocused(false)
    window.addEventListener('focus', alFocar)
    window.addEventListener('blur', alPerder)
    return () => {
      window.removeEventListener('focus', alFocar)
      window.removeEventListener('blur', alPerder)
    }
  }, [])

  return focused
}
