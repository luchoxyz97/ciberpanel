import { useEffect, useState } from 'react'

/**
 * El valor, pero recién después de que deje de cambiar por `ms`.
 *
 * Existe para lo que se teclea. El diálogo de editar una VM metía el formulario
 * serializado en la `queryKey` de la previsualización: cada carácter del nombre
 * era una clave nueva, o sea **un `POST` por tecla** y una entrada de caché por
 * cada estado intermedio. Renombrar a `web-produccion` eran catorce pedidos
 * para catorce respuestas que nadie llegaba a leer.
 */
export function useDebounced<T> (value: T, ms = 300): T {
  const [debounced, setDebounced] = useState(value)

  useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])

  return debounced
}
