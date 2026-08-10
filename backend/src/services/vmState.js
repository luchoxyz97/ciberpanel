'use strict'

const db = require('../db/knex')
const hostInventory = require('./hostInventory')

/**
 * El estado de una VM, preguntado a libvirt y no a la base.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE
 * ------------------------------------------------------------------------
 *
 * `vms.last_known_state` es un CACHE, y hasta ahora nadie lo refrescaba: solo lo
 * escribian las acciones del panel (encender, apagar, suspender, provisionar).
 * Eso deja dos agujeros por los que la base termina mintiendo, y mintiendo para
 * siempre, porque no hay nada que la corrija despues:
 *
 *  1. **El huesped se apaga solo.** Alguien hace "Inicio -> Apagar" adentro de
 *     Windows, el sistema se cae, o la VM la apaga un `virsh` a mano. libvirt se
 *     entera; la base no.
 *
 *  2. **El apagado del panel se pasa del timeout.** `libvirtDomain.shutdownDomain`
 *     sondea hasta `VIRSH_SHUTDOWN_TIMEOUT_MS` (30 s por defecto) y si se vence
 *     devuelve `{ stopped: false }`. Windows 10 LTSC tarda mas que eso en un
 *     apagado normal, y muchisimo mas si instala actualizaciones al apagar. La
 *     VM termina apagada dos minutos despues y en la base sigue diciendo
 *     `running`.
 *
 * El sintoma que lo destapo: una VM apagada a la que el panel se negaba a
 * asignarle una IP publica repitiendo "la VM tiene que estar apagada".
 *
 * ------------------------------------------------------------------------
 * LAS MARCAS DE OPERACION NO SE PISAN
 * ------------------------------------------------------------------------
 *
 * `last_known_state` guarda DOS cosas distintas en la misma columna: el estado
 * de libvirt (`running`, `shut off`, ...) y las marcas de que el panel esta
 * trabajando sobre la VM (`provisioning`, `deleting`), que pone `beginOp` y mira
 * `assertSinOperacionEnCurso`.
 *
 * Sincronizar sin distinguirlas seria un desastre silencioso: mientras se
 * provisiona una VM el dominio ya existe y libvirt lo reporta `running`, asi que
 * el primer refresco del listado borraria el `provisioning` y con el la unica
 * proteccion contra que alguien reinstale o borre la VM en medio del alta. Por
 * eso las marcas se respetan en los dos sentidos -- ni se leen de libvirt ni se
 * sobrescriben-- y el `UPDATE` ademas lleva su propio `whereNotIn`, que es lo que
 * cierra la carrera entre un refresco ya en vuelo y un `beginOp` que acaba de
 * entrar.
 */

/** Valores de `last_known_state` que NO son estados de libvirt sino marcas del panel. */
const MARCAS_DE_OPERACION = ['provisioning', 'deleting']

function esMarcaDeOperacion (estado) {
  return MARCAS_DE_OPERACION.includes(estado)
}

/**
 * Guarda el estado observado si difiere del que hay en la base.
 *
 * No es "arreglar la base de paso": es la unica escritura periodica que tiene
 * esta columna, y de ella dependen el listado, el dashboard y los guards de
 * edicion. Silenciosa a proposito -- devuelve el estado, no lanza-- porque todos
 * sus llamadores estan sirviendo otra cosa y ninguno deberia fallar porque una
 * escritura de cache no salio.
 */
async function sincronizar (vmId, guardado, vivo) {
  if (!vivo || vivo === guardado) return guardado
  if (esMarcaDeOperacion(guardado)) return guardado
  try {
    await db('vms')
      .where({ id: vmId })
      .whereNotIn('last_known_state', MARCAS_DE_OPERACION)
      .update({ last_known_state: vivo, state_synced_at: db.fn.now(), updated_at: db.fn.now() })
  } catch { /* la vista que la llamo tiene que salir igual */ }
  return vivo
}

/**
 * El estado real de UNA VM, sincronizando la base de paso.
 *
 * Si libvirt no contesta se devuelve lo guardado. La precedencia es esa y no la
 * inversa: cuando no se puede consultar el estado real, un guard que bloquea por
 * un dato que ya se sabe poco confiable deja al usuario sin salida, que es
 * exactamente el bug que esto viene a arreglar.
 */
async function estadoReal (vm) {
  if (esMarcaDeOperacion(vm.last_known_state)) return vm.last_known_state
  const vivo = await hostInventory.domainState(vm.name).catch(() => null)
  return sincronizar(vm.id, vm.last_known_state, vivo)
}

/**
 * Estado real de un LOTE de VMs, con un solo `virsh` para todas.
 *
 * Devuelve `Map<id, estado>`. Lo usa el listado, asi que abrir la lista de VMs
 * -- que ademas se refresca sola-- pasa a corregir la base de todas las maquinas
 * de una: es lo que hace que el bug del estado viejo se cure solo en vez de
 * necesitar que alguien toque cada VM.
 *
 * Un fallo de libvirt devuelve el mapa con lo guardado y no rompe el listado.
 */
async function estadoRealLote (vms) {
  const porId = new Map(vms.map(vm => [vm.id, vm.last_known_state]))
  if (!vms.length) return porId

  const mapa = await hostInventory.domainStatesCached().catch(() => null)
  if (!mapa) return porId

  for (const vm of vms) {
    if (esMarcaDeOperacion(vm.last_known_state)) continue
    const vivo = mapa.get(vm.name)
    if (!vivo || vivo === vm.last_known_state) continue
    porId.set(vm.id, await sincronizar(vm.id, vm.last_known_state, vivo))
  }
  return porId
}

module.exports = {
  MARCAS_DE_OPERACION,
  esMarcaDeOperacion,
  sincronizar,
  estadoReal,
  estadoRealLote
}
