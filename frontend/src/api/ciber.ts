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
  /** Las imágenes que ESTE usuario puede pedir, ya filtradas por su clase. */
  imagenes?: Array<{ id: number, nombre: string, familia: string, logo: string | null }>
  clases?: ClaseEstado[]
}

export interface BloqueDeTiempo {
  id: number
  nombre: string
  minutos: number
  precio: number
  por_minuto: number
}

export const ciberApi = {
  mia: () => apiRequest<MiEstado>('/sesiones/mia'),
  pedir: (body: { clase?: 'gratis' | 'paga', template_id?: number }) =>
    apiRequest<Sesion>('/sesiones', { method: 'POST', body }),
  terminar: (id: number) =>
    apiRequest<{ minutos_devueltos: number, minutos: number }>(`/sesiones/${id}/terminar`, { method: 'POST' }),
  extender: (id: number, minutos: number) =>
    apiRequest<Sesion>(`/sesiones/${id}/extender`, { method: 'POST', body: { minutos } }),
  bloques: () => apiRequest<BloqueDeTiempo[]>('/tiempo/bloques'),
  saldo: () => apiRequest<{ minutos: number, windows_habilitado: boolean }>('/tiempo/saldo')
}
