import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { authApi } from '../api/endpoints'
import { useAuthStore } from './store'

export const AUTH_ME_KEY = ['auth', 'me'] as const

/**
 * El usuario de la sesión, reconciliado contra el servidor.
 *
 * Quien manda es `/auth/me`, no `sessionStorage`. El panel guardaba el usuario
 * al iniciar sesión y no lo revisaba nunca más: si un administrador cambiaba un
 * nombre, cargaba créditos o suspendía la cuenta, el afectado seguía viendo lo
 * de antes aunque apretara F5. El backend siempre estuvo fresco -- relee al
 * usuario de la base en cada request --; el que no preguntaba era el panel.
 *
 * La foto guardada sigue existiendo, pero degradada a semilla: entra como
 * `initialData` para que la pantalla pinte en el primer frame -- sin spinner en
 * cada recarga -- y con `initialDataUpdatedAt: 0` para que react-query la
 * considere vencida desde el arranque y revalide por detrás. Se ve lo viejo un
 * instante y lo nuevo lo reemplaza sin parpadeo.
 */
export function useAuthMe () {
  const accessToken = useAuthStore((s) => s.accessToken)

  return useQuery({
    queryKey: AUTH_ME_KEY,
    queryFn: authApi.me,
    enabled: Boolean(accessToken),
    // Función y no valor: se evalúa una sola vez, al sembrar la entrada.
    initialData: () => useAuthStore.getState().user ?? undefined,
    initialDataUpdatedAt: 0,
    staleTime: 30_000,
    // Volver a la pestaña es justo cuando el dato pudo haber cambiado sin que
    // el panel se entere. El default del panel es `false`; acá se invierte.
    refetchOnWindowFocus: true,
    // Un 401 o un 403 de cuenta suspendida no mejoran reintentando: el
    // reintento solo retrasa la expulsión.
    retry: false
  })
}

/**
 * `useAuthMe` que además vuelca el resultado al store. La usa SOLO el
 * `AuthGuard`: el store es lo que leen `hasPermission()`, la barra superior y
 * el saludo del panel, y esta es la única escritura que lo mantiene al día.
 */
export function useAuthSync () {
  const query = useAuthMe()
  const data = query.data

  // Dependencia ÚNICA `data`. Agregar acá el `user` del store -- como hacía el
  // AuthGuard viejo -- cierra el circuito efecto → setUser → user nuevo →
  // efecto: un pedido a /auth/me por render, para siempre. Con `data`, el
  // efecto corre solo cuando react-query entrega un objeto nuevo, y `setUser`
  // además no escribe si el contenido es idéntico.
  useEffect(() => {
    if (data) useAuthStore.getState().setUser(data)
  }, [data])

  return query
}
