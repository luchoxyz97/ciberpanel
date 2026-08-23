/** Cuántas sesiones gratis le quedan hoy, y cuándo se le libera la próxima. */
export interface CupoDelDia {
  tope: number
  usadas: number
  quedan: number
  /** Instante ISO en que sale de la ventana la más vieja. `null` si no usó ninguna. */
  libera_en: string | null
}

/**
 * La API del cliente del ciber.
 *
 * Aparte de `endpoints.ts` a propósito. Aquel es el panel de administración —
 * VMs, planes, plantillas, usuarios — y esto es lo que toca la cara del cliente:
 * cuatro llamadas y nada más. Mezclarlas obligaría a la pantalla del cliente a
 * cargar el módulo entero de administración, que es diez veces más grande y no
 * usa.
 */
import { apiRequest } from './client'

export type EstadoSesion = 'en_cola' | 'preparando' | 'activa' | 'terminada'

export interface LugarEnLaCola {
  id: number
  posicion: number
  de: number
  /** `null` = no se sabe. La pantalla dice «en breve» en vez de inventar. */
  segundos_estimados: number | null
}

export interface Sesion {
  id: number
  estado: EstadoSesion
  familia: 'linux' | 'windows'
  /** El id de la MÁQUINA, que es lo que abre la consola. No el de la sesión. */
  vm_id: number | null
  vm_nombre: string | null
  usuario: string | null
  password: string | null
  vence_at: string | null
  /** Ya calculado por el servidor: el reloj del teléfono suele estar mal puesto. */
  segundos_restantes: number | null
  cola?: LugarEnLaCola | null
  entregada_ya?: boolean
  /**
   * Si al terminar vuelve al banco lo que sobró.
   *
   * Lo dice el servidor a partir de la clase y NO se deduce acá: en la gratis el
   * tiempo se REINICIA --- son quince minutos por sesión, no un saldo --- y el
   * cartel de «terminar» prometía la devolución igual en las dos.
   */
  devuelve_sobrante?: boolean
  /**
   * Si se le puede sumar tiempo sin cortar. En la gratis no: ahí está el
   * momento de venta del ciber --- o pagás y seguís en la MISMA máquina con
   * todo abierto, o volvés a la fila y empezás de cero ---.
   */
  permite_extender?: boolean
  /**
   * Si la máquina está ENCENDIDA, que no es lo mismo que si la sesión está viva.
   *
   * `null` cuando no se pudo averiguar: ahí la pantalla no debe inventar que
   * está apagada ni ofrecer prenderla. Existe porque apagarla desde adentro
   * —el botón de apagar de XFCE, el menú de inicio de Windows— dejaba una
   * sesión viva, el reloj corriendo y una consola en negro.
   */
  encendida?: boolean | null
}

export interface ClaseEstado {
  clave: string
  nombre: string
  libres: number
  en_cola: number
  presupuesto: { sesiones: number, vcpus: number, memoria_mb: number }
  ocupado: { sesiones: number, vcpus: number, memoria_mb: number }
}

export interface MiEstado {
  sesion: Sesion | null
  minutos?: number
  /** Cuánto dura una sesión gratis. Sale de la clase, no de una constante acá. */
  minutos_gratis?: number
  gratis_habilitada?: boolean
  cupo_gratis?: CupoDelDia | null
  /** Las imágenes que ESTE usuario puede pedir, ya filtradas por su clase. */
  // `en_gratis` / `en_paga`: con que plan se puede prender cada sistema. Van
  // TODOS los del catalogo, incluidos los que el saldo actual no alcanza a
  // pagar --- esconderlos era el bug de «marque Windows como solo paga y
  // desaparecio de la pantalla» ---.
  imagenes?: Array<{
    id: number, nombre: string, familia: string, logo: string | null,
    en_gratis: boolean, en_paga: boolean,
    // Cuánta máquina entrega ESTA imagen en cada plan. Sale del plan de la
    // plantilla, y del tamaño de la clase cuando la plantilla no tiene uno.
    tamanio_gratis: { vcpus: number, memoria_mb: number, disco_gb: number },
    tamanio_paga: { vcpus: number, memoria_mb: number, disco_gb: number }
  }>
  clases?: ClaseEstado[]
}

export interface BloqueDeTiempo {
  id: number
  nombre: string
  minutos: number
  precio: number
  por_hora: number
}

/** Lo que el ciber ofrece, sin sesión. Lo lee la página de inicio. */
export interface Vidriera {
  bloques: Array<{ nombre: string, minutos: number, precio: number }>
  sistemas: Array<{ nombre: string, familia: string, logo: string | null, memoria_mb: number, disco_gb: number }>
  /** `null` cuando la sesión gratis está apagada: la pantalla deja de ofrecerla. */
  gratis: { minutos: number, vcpus: number, memoria_mb: number, disco_gb: number } | null
  paga: { vcpus: number, memoria_mb: number, disco_gb: number, permite_extender: boolean } | null
}

export const ciberApi = {
  mia: () => apiRequest<MiEstado>('/sesiones/mia'),
  pedir: (body: { clase?: 'gratis' | 'paga', template_id?: number }) =>
    apiRequest<Sesion>('/sesiones', { method: 'POST', body }),
  terminar: (id: number) =>
    apiRequest<{ minutos_devueltos: number, minutos: number }>(`/sesiones/${id}/terminar`, { method: 'POST' }),
  extender: (id: number, minutos: number) =>
    apiRequest<Sesion>(`/sesiones/${id}/extender`, { method: 'POST', body: { minutos } }),
  /** Prender, reiniciar o apagar la máquina SIN terminar la sesión. */
  energia: (id: number, accion: 'encender' | 'reiniciar' | 'apagar') =>
    apiRequest<{ encendida: boolean | null }>(`/sesiones/${id}/energia`, { method: 'POST', body: { accion } }),
  bloques: () => apiRequest<BloqueDeTiempo[]>('/tiempo/bloques'),
  saldo: () => apiRequest<{ minutos: number, windows_habilitado: boolean }>('/tiempo/saldo'),
  /**
   * La vidriera: lo que el ciber ofrece, SIN sesión.
   *
   * Es la única llamada de este archivo que funciona sin token, y existe para
   * que la página de inicio no escriba los precios a mano. Los bloques se editan
   * en «Tiempo», los minutos gratis en «Topes» y los sistemas en «Plantillas»:
   * si la puerta del negocio no leyera de ahí, cada cambio en cualquiera de esas
   * tres pantallas la dejaría anunciando otra cosa, y la página seguiría
   * abriendo perfecto.
   */
  vidriera: () => apiRequest<Vidriera>('/vidriera')
}
