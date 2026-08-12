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

/**
 * El predicado, en un solo lugar para que no puedan divergir dos versiones.
 *
 * Las columnas van calificadas con `vms.` a proposito: estos filtros viajan
 * DENTRO de un subquery cuyo outer es `vpn_networks`, que tiene columnas con el
 * mismo nombre (`admin_suspended`, y `suspend_reason` en el predicado de abajo).
 * Sin el prefijo, a que tabla se liga cada una lo decide una regla de resolucion
 * de MySQL y no lo escrito -- y una ambiguedad asi no falla, contesta otra cosa.
 */
function aplicarFiltroVmPrivadaActiva (q) {
  return q.whereNotNull('vms.private_ip').where('vms.admin_suspended', 0)
}

/**
 * Una VM privada que una RECARGA todavia puede devolver a la vida.
 *
 * Existe por un caso que "activa" no puede distinguir, y que es la diferencia
 * entre arreglar un bug y romperle la VPN a todos los deudores del panel.
 *
 * Quedarse sin saldo suspende TODAS las VMs facturables del usuario
 * (`suspendForDebt`), asi que **un deudor no tiene ninguna VM privada activa por
 * definicion**. Si la regla de "sin maquinas" mirara ese predicado, reetiquetaria
 * como "sin maquinas privadas activas" a la red de cada usuario suspendido por
 * deuda -- y ese motivo `resumeIfSolvent` no lo levanta, porque el suyo es otro--.
 * El resultado seria que el usuario recarga, sus VMs vuelven, y su VPN se queda
 * abajo con un cartel que le habla de maquinas cuando lo que hizo fue pagar. El
 * "pague y sigue sin funcionar" que este proyecto ya diagnostico mal una vez,
 * otra vez y por la puerta de al lado.
 *
 * Entonces: una VM suspendida POR DEUDA **cuenta** como destino. No esta andando,
 * pero vuelve sola en cuanto el saldo se arregla, y mientras tanto la red tiene a
 * donde llegar. Una VM BORRADA no vuelve con ninguna recarga, y es la unica
 * situacion en la que la red se quedo sin destino de verdad.
 */
function aplicarFiltroVmPrivadaRecuperable (q) {
  return q.whereNotNull('vms.private_ip').where((s) => s
    .where('vms.admin_suspended', 0)
    .orWhere('vms.suspend_reason', billing.SUSPEND_REASON))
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
  throw ApiError.badRequestKey('errors.vpn.needsPrivateVm')
}

/**
 * Reconcilia la suspension de las redes contra la condicion, en los dos
 * sentidos. La corre el ciclo de cobro.
 *
 * Solo toca las redes cuyo `suspend_reason` es el de esta regla o el de la deuda:
 * una que apago un administrador a mano no la levanta -- ni la reetiqueta--
 * nadie automaticamente. Filtrar por el motivo exacto es lo que evita que las
 * tres suspensiones se pisen -- el mismo cuidado que `resumeIfSolvent` ya tenia
 * con las VMs.
 *
 * ------------------------------------------------------------------------
 * POR QUE TAMBIEN MIRA LAS QUE YA ESTABAN SUSPENDIDAS
 * ------------------------------------------------------------------------
 *
 * Esto antes bajaba solo redes VIVAS (`admin_suspended = 0`), y ese filtro dejaba
 * pasar el caso que produjo el bug: una red que ya estaba bajada POR DEUDA y a la
 * que, estando abajo, le BORRARON su ultima maquina. Como la regla no la miraba,
 * la fila conservaba el motivo viejo y a partir de ahi mentia -- decia "sin
 * creditos" cuando lo que le faltaba eran maquinas--. Es exactamente lo que le
 * paso a la red que sobrevivio al borrado de una VM de prueba: primero se
 * suspendio por saldo, veinticuatro horas despues el barrido de vencidas se llevo
 * su unica VM, y quedo en un estado del que ninguna regla se hacia cargo.
 *
 * Y no era solo una etiqueta equivocada. `resumeIfSolvent` levanta por motivo
 * exacto, asi que con el motivo de la deuda puesto **una recarga revivia una red
 * que no llega a ningun lado**: se reanudaba, empezaba a devengar, y recien el
 * ciclo siguiente la volvia a bajar. El dueño pagaba por un tunel hacia ninguna
 * parte y veia su red prenderse y apagarse sola.
 *
 * Reetiquetar es lo que corta las dos cosas. La precedencia queda: **manual gana
 * siempre** -- no se toca lo que decidio una persona--, y entre las dos
 * automaticas gana "sin maquinas", porque recargar no le devuelve una VM a nadie.
 * Por eso el filtro es una lista blanca de un motivo exacto y no un
 * `whereNotNull('suspend_reason')`: con eso, una red que un administrador bajo
 * por abuso quedaria bajo una regla que la puede volver a levantar sola.
 *
 * Y por eso tambien el reetiquetado NO usa el mismo predicado que la suspension,
 * sino el de `aplicarFiltroVmPrivadaRecuperable`, que es donde esta explicado el
 * pozo: con el predicado de "activa", esta regla le cambiaria el motivo a la red
 * de TODOS los deudores, porque un deudor no tiene ninguna VM activa por
 * definicion.
 */
async function reconciliarSuspensiones (trx = db) {
  const suspendidas = []
  const reetiquetadas = []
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

  // Redes que YA estaban bajadas por deuda y cuya causa real paso a ser otra:
  // mientras estaban abajo se les borro la ultima maquina. El bloque de arriba
  // no las ve -- filtra por `admin_suspended = 0`-- y ese filtro no se puede
  // sacar sin caer en el pozo que documenta el predicado "recuperable".
  //
  // No se toca `admin_suspended`, que ya vale 1, ni `billed_until`: la red no
  // devengo mientras estuvo abajo y el reloj lo reinicia `liftVpnSuspension` el
  // dia que vuelva. Lo unico que cambia es el motivo -- y con el, QUIEN puede
  // levantarla.
  const aReetiquetar = await trx('vpn_networks')
    .where({ admin_suspended: 1, suspend_reason: billing.SUSPEND_REASON })
    .whereNotExists((s) => aplicarFiltroVmPrivadaRecuperable(
      s.select(1).from('vms').whereRaw('vms.owner_user_id = vpn_networks.owner_user_id')
    ))
    .select('id', 'name', 'owner_user_id')

  if (aReetiquetar.length) {
    await trx('vpn_networks').whereIn('id', aReetiquetar.map(r => r.id)).update({
      suspend_reason: billing.SUSPEND_REASON_VPN_SIN_VM,
      updated_at: trx.fn.now()
    })
    reetiquetadas.push(...aReetiquetar)
  }

  // Redes bajadas por esta misma regla cuyo dueño volvio a cumplirla.
  //
  // Una red recien reetiquetada no puede caer tambien aca, y no hace falta
  // excluirla a mano: "activa" esta CONTENIDO en "recuperable", asi que para
  // estar en los dos cohortes su dueño tendria que no tener ninguna recuperable
  // y a la vez tener una activa.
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

  return { suspendidas, reetiquetadas, reanudadas }
}

module.exports = {
  aplicarFiltroVmPrivadaActiva,
  aplicarFiltroVmPrivadaRecuperable,
  tieneVmPrivadaActiva,
  assertPuedeTenerVpn,
  reconciliarSuspensiones
}
