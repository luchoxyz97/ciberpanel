/**
 * Corre las tareas de a `limite` a la vez, en vez de todas juntas.
 *
 * Las acciones en lote del listado de VMs disparaban una mutación por VM
 * seleccionada, todas en paralelo: «seleccionar todo» sobre cien VMs eran cien
 * `POST /vms/:id/start` simultáneos, y cada arranque del backend encadena
 * procesos `virsh` y una espera al agente del huésped. El navegador igual no
 * abre cien conexiones —las encola él— pero el servidor sí recibe la avalancha
 * cuando las libera.
 *
 * No corta nada ni aborta al primer error: las tareas que fallan resuelven como
 * fallidas y el resto sigue, que es lo que se espera de «apagá estas ocho».
 */
export async function conCola<T> (tareas: Array<() => Promise<T>>, limite = 4): Promise<void> {
  let siguiente = 0

  async function trabajador () {
    while (siguiente < tareas.length) {
      const mia = siguiente++
      await tareas[mia]().catch(() => { /* cada tarea reporta su propio error */ })
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limite, tareas.length) }, trabajador)
  )
}
