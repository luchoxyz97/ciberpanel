import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { create } from 'zustand'
import type { OsFamily } from '../../api/endpoints'

/**
 * Estado del alta de VM en curso y de sus credenciales de una sola vista.
 *
 * Vive SOLO en memoria: no toca `localStorage` ni `sessionStorage`. Esa
 * decisión es la que da la semántica pedida —la contraseña sobrevive al salto
 * del asistente a la página de detalle, pero desaparece con un F5— y además
 * evita dejar la contraseña escrita en el disco del cliente, que es lo que
 * pasaría con cualquiera de los dos storages.
 *
 * El backend tampoco puede volver a mostrarla: guarda solo el hash.
 */

/**
 * Qué operación está mostrando la barra. El alta y la reinstalación comparten
 * todo el mecanismo —el mismo endpoint de progreso, el mismo cartel de
 * credenciales— y sólo se diferencian en los textos.
 */
export type JobKind = 'create' | 'reinstall'

export interface OneTimeCredentials {
  vmId: number
  vmName: string
  kind?: JobKind
  osFamily: OsFamily
  /** Ausente cuando el alta fue con clave SSH: en ese caso no se genera contraseña. */
  password?: string
  username: string
  /**
   * Si la VM publica a internet, que es lo único que decide si hay un acceso
   * desde afuera. Antes acá viajaba el modo del bridge, y desde que toda VM
   * nace en la NAT compartida —también las que piden IP pública— ese modo dejó
   * de responder la pregunta: una VM con pública se anunciaba como inalcanzable
   * y el cartel escondía el puerto que se le acababa de sortear.
   */
  tienePublica: boolean
  /** IP efectiva: la pública si tiene, la privada si no. */
  host: string | null
  /** Puerto público ofuscado que mapea al 22/3389 interno. `null` sin pública. */
  port: number | null
  notes?: string
}

interface ProvisioningState {
  /**
   * Alta en curso. `vmId` queda en null mientras el POST está en vuelo.
   *
   * `startedAt` es el momento en que empezó ESTA operación, y por eso vive acá y
   * no en el diálogo: el diálogo está montado en el AppShell desde que el
   * usuario entra al panel y nunca se desmonta, así que un `useState` suyo mide
   * el tiempo que la sesión lleva abierta, no el que lleva el alta.
   */
  job: { vmId: number | null, vmName: string, startedAt: number, kind: JobKind } | null
  /** Credenciales a mostrar una única vez. */
  creds: OneTimeCredentials | null
  /** El diálogo de progreso se puede cerrar sin cancelar nada. */
  modalOpen: boolean

  /** El asistente envió el POST: abre el diálogo antes de tener el id. */
  start: (vmName: string) => void
  /**
   * Igual que `start` pero con el id ya conocido, que es el caso de la
   * reinstalación: se dispara desde la página de la VM, así que la barra puede
   * empezar a consultar el progreso mientras el POST todavía está en vuelo.
   */
  startFor: (vmId: number, vmName: string, kind: JobKind) => void
  /** Llegó la respuesta: ya hay id y credenciales. */
  attach: (creds: OneTimeCredentials) => void
  /** El alta falló: se cierra todo (el error lo muestra el asistente). */
  fail: () => void
  closeModal: () => void
  /**
   * Se abandonó la página de la VM (o el usuario acusó recibo): las
   * credenciales se pierden para siempre. El progreso NO se toca — que el alta
   * siga informándose es independiente de haber visto la contraseña.
   */
  forgetCredentials: () => void
  /** Reinicio total del estado. */
  clear: () => void
}

export const useProvisioningStore = create<ProvisioningState>((set) => ({
  job: null,
  creds: null,
  modalOpen: false,

  start: (vmName) => set({ job: { vmId: null, vmName, startedAt: Date.now(), kind: 'create' }, creds: null, modalOpen: true }),
  startFor: (vmId, vmName, kind) => set({ job: { vmId, vmName, startedAt: Date.now(), kind }, creds: null, modalOpen: true }),
  // `startedAt` y `kind` se conservan del job que abrió `start()`: la operación
  // empezó cuando se envió el POST, no cuando llegó la respuesta. Si no hay job
  // -- no debería--, se toma ahora, que es mejor que dejarlo en undefined.
  attach: (creds) => set((s) => ({
    job: {
      vmId: creds.vmId,
      vmName: creds.vmName,
      startedAt: s.job?.startedAt ?? Date.now(),
      kind: creds.kind ?? s.job?.kind ?? 'create'
    },
    creds
  })),
  fail: () => set({ job: null, creds: null, modalOpen: false }),
  closeModal: () => set({ modalOpen: false }),
  forgetCredentials: () => set({ creds: null }),
  clear: () => set({ job: null, creds: null, modalOpen: false })
}))

/**
 * Borra las credenciales cuando el usuario se va de la página de la VM.
 *
 * Va atado a la RUTA y no al desmontaje del componente a propósito. Con el
 * cleanup de un `useEffect` en la página de detalle, React en StrictMode
 * (desarrollo) monta, desmonta y vuelve a montar: el cleanup se dispararía en
 * ese desmontaje simulado y la contraseña se perdería antes de verse.
 *
 * El `seen` evita la carrera del otro extremo: el asistente hace `attach()` y
 * `navigate()` juntos, y sin ese guardia un render intermedio con la ruta vieja
 * borraría las credenciales apenas creadas. Solo se olvida algo que ya se llegó
 * a mostrar.
 */
export function useForgetCredentialsOnLeave () {
  const location = useLocation()
  const creds = useProvisioningStore((s) => s.creds)
  const forget = useProvisioningStore((s) => s.forgetCredentials)
  const seen = useRef(false)

  useEffect(() => {
    if (!creds) { seen.current = false; return }
    if (location.pathname === `/vms/${creds.vmId}`) { seen.current = true; return }
    if (seen.current) forget()
  }, [location.pathname, creds, forget])
}

/**
 * Comando de acceso listo para pegar, o null si no hay ninguno que dar.
 *
 * Una VM en NAT compartida no es alcanzable desde internet: un
 * `ssh usuario@172.20.0.5` no andaría desde ningún lado donde el usuario esté, y
 * ofrecerlo sería peor que no ofrecer nada. Para esas VMs el acceso son las dos
 * consolas del panel, que el cartel muestra en su lugar.
 */
export function sshCommand (c: OneTimeCredentials): string | null {
  if (!c.tienePublica || c.osFamily === 'windows' || !c.host) return null
  return c.port && c.port !== 22
    ? `ssh ${c.username}@${c.host} -p ${c.port}`
    : `ssh ${c.username}@${c.host}`
}

/** Destino RDP listo para pegar, o null si el medio no es RDP alcanzable. */
export function rdpTarget (c: OneTimeCredentials): string | null {
  if (!c.tienePublica || c.osFamily !== 'windows' || !c.host) return null
  return c.port ? `${c.host}:${c.port}` : c.host
}
