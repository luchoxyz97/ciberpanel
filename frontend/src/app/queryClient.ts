import { QueryClient } from '@tanstack/react-query'
import { ApiError } from '../api/ApiError'

/**
 * El cliente de react-query del panel, fuera de `main.tsx` para que también lo
 * puedan usar módulos que no son componentes -- el cliente HTTP, sin ir más
 * lejos, que necesita vaciar la caché cuando expulsa una sesión.
 *
 * `refetchOnWindowFocus: false` es el default del panel a propósito: las
 * pantallas traen listados grandes y refrescarlos con cada Alt+Tab es ruido.
 * Las pocas consultas donde volver a la pestaña SÍ es el momento de refrescar
 * -- el saldo y el usuario de la sesión -- lo piden explícitamente.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Un reintento para el corte de red de un segundo, pero NUNCA sobre un
      // 4xx: un 403 de permisos o un 404 de una VM borrada dan exactamente lo
      // mismo la segunda vez. Reintentarlos duplicaba cada error, y con una
      // consulta que se repite cada 5 s eso es el doble de ruido inútil.
      retry: (intentos, error) => intentos < 1 && !(error instanceof ApiError && error.status < 500),
      refetchOnWindowFocus: false,
      /**
       * Medio minuto de vigencia por defecto, en vez de cero.
       *
       * Con `staleTime: 0` —el default de react-query— cada montaje vuelve a
       * pedir: ir Panel → VMs → Panel → VMs en diez segundos eran ocho o diez
       * consultas idénticas. Esto NO retrasa lo que cambia por acción del
       * usuario: toda mutación invalida su clave y la invalidación refetchea
       * sin mirar el `staleTime`. Lo que evita es repreguntar por navegar.
       */
      staleTime: 30_000
    }
  }
})

/**
 * Catálogos: planes, plantillas, precios, bridges, opciones de red.
 *
 * Los cambia un superadmin de vez en cuando y las pantallas que los editan
 * invalidan su clave al guardar, así que media hora sería defendible. Cinco
 * minutos es el punto donde ya no se nota el pedido y sigue siendo obvio que
 * nada quedó pegado.
 */
export const CATALOGO_STALE_MS = 5 * 60_000

/**
 * Vacía la caché al cerrar sesión y al ser expulsado.
 *
 * Sin esto, quien inicie sesión con otra cuenta en la misma pestaña ve por un
 * instante las VMs, el saldo y los usuarios del anterior: react-query conserva
 * la caché en memoria, y no la limpia ningún `sessionStorage.removeItem`.
 *
 * En el próximo tick y no ahora: primero tiene que correr la navegación a
 * `/login` y desmontarse el `AppShell`. Vaciarla con los observadores todavía
 * montados los haría refetchear -- ya sin token -- antes de desaparecer.
 */
export function resetAppQueries () {
  setTimeout(() => queryClient.clear(), 0)
}
