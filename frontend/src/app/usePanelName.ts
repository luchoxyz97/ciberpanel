import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { settingsApi } from '../api/endpoints'

/** Lo que se muestra mientras la consulta viaja, y si el backend no contesta. */
const POR_DEFECTO = 'LuchoVMs'

export const PANEL_NAME_QUERY_KEY = ['panel-name']

/**
 * Ajustes públicos del panel: el nombre, el isotipo y el correo de contacto.
 *
 * La clave sigue llamándose `panel-name` aunque ahora traiga también la imagen.
 * Renombrarla obligaría a tocar los dos lugares que la invalidan a mano
 * (`SettingsPage` y `PlansPage`) sin ganar nada.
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

/**
 * Nombre + isotipo: la marca completa, que es lo que pinta `PanelBrand`.
 *
 * Llama a `usePanelName()` en vez de leer el nombre por su cuenta para no
 * duplicar el efecto que escribe el `<title>` del documento. Son dos usos de
 * `usePublicSettings()` con la MISMA clave, así que react-query los resuelve
 * contra la misma entrada de caché: no hay un segundo pedido.
 */
export function usePanelBrand (): { name: string, logoUrl: string | null } {
  const query = usePublicSettings()
  const name = usePanelName()
  return { name, logoUrl: query.data?.logo_url || null }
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
