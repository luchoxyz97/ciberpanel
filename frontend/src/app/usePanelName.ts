import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { settingsApi } from '../api/endpoints'

/** Lo que se muestra mientras la consulta viaja, y si el backend no contesta. */
const POR_DEFECTO = 'VPS Control Panel'

export const PANEL_NAME_QUERY_KEY = ['panel-name']

/**
 * Ajustes públicos del panel: el nombre y el correo de contacto.
 *
 * Van por API y no por variables de Vite porque el frontend es un build
 * **estático**: un `import.meta.env.VITE_PANEL_NAME` quedaría compilado adentro
 * del bundle y cambiarlo exigiría recompilar y volver a publicar. Desde la base
 * se cambian y se ven en el próximo refresco.
 *
 * `staleTime: Infinity` porque son textos que cambian una vez cada nunca: sin
 * eso, react-query los revalidaría en cada foco de ventana y en cada montaje, y
 * serían pedidos a una respuesta que no se mueve. Al guardarlos, la pantalla de
 * ajustes invalida la clave a mano.
 *
 * Es la única consulta del panel que funciona **sin sesión**: la usan el login
 * y la pantalla de cuenta suspendida, que por definición no tienen token.
 */
export function usePublicSettings () {
  return useQuery({
    queryKey: PANEL_NAME_QUERY_KEY,
    queryFn: settingsApi.public,
    staleTime: Infinity
  })
}

/** Solo el nombre, que es lo que necesitan la barra y el título del documento. */
export function usePanelName () {
  const query = usePublicSettings()
  const name = query.data?.panel_name || POR_DEFECTO

  // El `<title>` del documento sale del mismo lugar: tenerlo escrito a mano en
  // `index.html` hacía que la pestaña dijera una cosa y el encabezado otra.
  useEffect(() => { document.title = name }, [name])

  return name
}
