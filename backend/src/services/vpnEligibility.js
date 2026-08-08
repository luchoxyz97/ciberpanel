'use strict'

const db = require('../db/knex')
const billing = require('./billing')
const { ApiError } = require('../utils/errors')

/**
 * Quien tiene derecho a que su VPN funcione.
 *
 * La regla: una red VPN existe para llegar a las maquinas privadas de su dueño.
 * Si el dueño no tiene ninguna maquina privada activa, la red no tiene destino
 * -- lo unico que hace es reservar un bloque del rango y sostener peers escritos
 * en el kernel del host-- y el servicio se suspende.
 *
 * ------------------------------------------------------------------------
 * QUE SIGNIFICA "MAQUINA PRIVADA ACTIVA"
 * ------------------------------------------------------------------------
 *
 * **Privada** es `vms.private_ip IS NOT NULL`. No existe ninguna columna
 * `network_mode` en este esquema: el modo vive en `network_bridges.mode`, y la
 * invariante que documenta `routes/vms.js` es que una VM `nat_shared` SIEMPRE
 * tiene privada y una `dedicated_ip` heredada NUNCA la tiene. `private_ip` es
 * entonces el predicado directo, y ademas no necesita join.
 *
 * **Activa** es `admin_suspended = 0`, o sea el estado ADMINISTRATIVO, y no el
 * de energia. Es una decision, no un descuido:
 *
 *   - Apagar una VM es una operacion normal -- mantenimiento, ahorro, un
 *     reinicio-- y cortar el tunel en ese momento produce exactamente el sintoma
 *     que este proyecto ya diagnostico mal una vez: el cliente ve "0 B
 *     recibido" y parece un problema de firewall o de MTU.
 *   - `last_known_state` es una CACHE que sincroniza el reconciliador cada 15
 *     minutos, no la verdad. La verdad es `virsh domstate`, que hay que ir a
 *     buscar al hipervisor: colgar de ahi una regla que corre en cada ciclo de
 *     cobro seria un proceso por VM por minuto.
 *
 * Si algun dia se quiere el criterio estricto, es cambiar la condicion de esta
 * consulta por `last_known_state = 'running'` -- y asumir el costo de que la
 * cache este atrasada hasta 15 minutos.
 */

/** El predicado, en un solo lugar para que no puedan divergir dos versiones. */
function aplicarFiltroVmPrivadaActiva (q) {
  return q.whereNotNull('private_ip').where('admin_suspended', 0)
}

async function tieneVmPrivadaActiva (userId, trx = db) {
  const fila = await aplicarFiltroVmPrivadaActiva(
    trx('vms').where({ owner_user_id: userId })
  ).select('id').first()
  return Boolean(fila)
}

/**
 * Puerta de las operaciones que crean o amplian una VPN.
 *
 * El mensaje explica QUE falta y por que, en vez de un 403 pelado: la causa
 * -- "no tenes ninguna maquina con red privada"-- es completamente invisible
 * desde la pantalla de la VPN, y sin decirlo el usuario no tiene forma de
 * adivinar que lo que le falta esta en otra seccion del panel.
 */
async function assertPuedeTenerVpn (userId, trx = db) {
  if (await tieneVmPrivadaActiva(userId, trx)) return true
  throw ApiError.badRequest(
    'La VPN sirve para llegar a tus máquinas privadas y no tenés ninguna activa. ' +
    'Creá una máquina con red privada (o reanudá una suspendida) y volvé a intentar.'
  )
}

/**
 * Reconcilia la suspension de las redes contra la condicion, en los dos
 * sentidos. La corre el ciclo de cobro.
 *
 * Solo toca las redes cuyo `suspend_reason` es el de esta regla: una red bajada
 * por deuda la levanta `resumeIfSolvent` cuando el usuario recarga, y una que
 * apago un administrador a mano no la levanta nadie automaticamente. Filtrar por
 * el motivo exacto es lo que evita que las tres suspensiones se pisen -- el
 * mismo cuidado que `resumeIfSolvent` ya tenia con las VMs.
 */
async function reconciliarSuspensiones (trx = db) {
  const suspendidas = []
  const reanudadas = []

  // Redes vivas cuyo dueño se quedo sin maquinas privadas activas.
  const aBajar = await trx('vpn_networks')
    .where('admin_suspended', 0)
    .whereNotExists((s) => aplicarFiltroVmPrivadaActiva(
      s.select(1).from('vms').whereRaw('vms.owner_user_id = vpn_networks.owner_user_id')
    ))
    .select('id', 'name', 'owner_user_id')

  if (aBajar.length) {
    await trx('vpn_networks').whereIn('id', aBajar.map(r => r.id)).update({
      admin_suspended: true,
      suspend_reason: billing.SUSPEND_REASON_VPN_SIN_VM,
      updated_at: trx.fn.now()
    })
    suspendidas.push(...aBajar)
  }

  // Redes bajadas por esta misma regla cuyo dueño volvio a cumplirla.
  const aLevantar = await trx('vpn_networks')
    .where({ admin_suspended: 1, suspend_reason: billing.SUSPEND_REASON_VPN_SIN_VM })
    .whereExists((s) => aplicarFiltroVmPrivadaActiva(
      s.select(1).from('vms').whereRaw('vms.owner_user_id = vpn_networks.owner_user_id')
    ))
    .select('id', 'name', 'owner_user_id')

  if (aLevantar.length) {
    // Por `liftVpnSuspension` y no por un UPDATE suelto: reanudar tiene que
    // reiniciar el reloj de facturacion o se le cobra al dueño todo el tiempo
    // que la red estuvo caida, que es justo lo que no devengo.
    await billing.liftVpnSuspension(aLevantar.map(r => r.id), trx)
    reanudadas.push(...aLevantar)
  }

  return { suspendidas, reanudadas }
}

module.exports = {
  aplicarFiltroVmPrivadaActiva,
  tieneVmPrivadaActiva,
  assertPuedeTenerVpn,
  reconciliarSuspensiones
}
