'use strict'

const db = require('../db/knex')
const billing = require('./billing')
const wgEngine = require('./wgEngine')
const networkEngine = require('./networkEngine')

/**
 * Baja de una red VPN, entera y en un solo lugar.
 *
 * Esto vivia dentro de `DELETE /vpn/networks/:id` y ahora tiene un segundo
 * llamador -- el barrido de VMs de prueba, que borra las redes que quedan sin
 * destino cuando le borra la ultima maquina a un trial-- y un tercero, el script
 * de limpieza. Copiarlo habria sido copiar tambien sus cuatro precauciones, y la
 * copia que se olvida de una no falla: deja peers vivos en el kernel de un
 * servicio que ninguna pantalla muestra mas.
 *
 * El orden NO es intercambiable:
 *
 *   1. Se cierra el cobro ANTES de borrar la fila. Es el mismo motivo por el que
 *      `vmProvisioning.deleteVm` llama a `billing.settleVm` antes del `del()`:
 *      despues no queda de donde leer la tarifa ni hasta cuando estaba cobrada,
 *      y todo lo devengado desde el ultimo ciclo saldria gratis. El movimiento
 *      queda en el libro mayor con el NOMBRE de la red, que por eso se guarda
 *      ahi como texto y no como FK.
 *   2. Se leen las claves publicas y las VMs autorizadas ANTES de borrar. El
 *      kernel no tiene claves foraneas: `vpn_peers` se va por CASCADE y con el
 *      la unica lista de que sacar de WireGuard.
 *   3. Recien ahi se borra la fila.
 *   4. Y despues se reconcilia el host.
 *
 * Best-effort del lado del sistema, igual que `deleteVm`: la fila ya no esta, y
 * un `wg` que falle no puede convertir una baja consumada en un error. Lo que no
 * se haya podido sacar lo levanta `wgEngine.syncAllPeers` en el reconciliador
 * periodico, que compara el kernel contra la base y quita todo lo que sobra.
 */
async function eliminarRed (network) {
  await billing.settleVpnNetwork(network.id).catch((err) => {
    console.warn(`[billing] no se pudo cerrar la cuenta de la red VPN ${network.name}: ${err.message}`)
  })

  const claves = await db('vpn_peers').where({ vpn_network_id: network.id }).pluck('public_key')
  const vms = await vmsDeLaRed(network.id)

  await db('vpn_networks').where({ id: network.id }).del()

  for (const clave of claves) {
    // Uno que falle no debe impedir que se quiten los demas: quedarse a mitad
    // de camino deja peers vivos que ya no figuran en ninguna pantalla.
    await wgEngine.removePeer(clave, network.interface).catch(() => {})
  }

  await networkEngine.syncAllRules().catch((err) => {
    console.error(`[vpn] no se pudo regenerar el firewall tras borrar la red ${network.name}: ${err.message}`)
  })

  // Sacar el peer del kernel ya deja al integrante sin poder mandar nada, asi
  // que esto es redundante hoy. Va igual para que el corte no dependa de por que
  // via se revoco: si un `removePeer` falla, arriba se lo traga un `.catch`.
  await networkEngine.cortarAccesoVpn(
    network.subnet_cidr,
    vms.flatMap(v => [v.private_ip, v.ip_address])
  ).catch(() => {})

  return { peers: claves.length }
}

/**
 * Las VMs que una red tiene autorizadas, con lo justo para mostrarlas y para
 * cortarles los flujos vivos.
 *
 * Vive aca y no en la ruta porque `eliminarRed` la necesita, y tener dos
 * versiones de esta consulta -- una que trae `ip_address` y otra que no-- seria
 * un `cortarAccesoVpn` que corta la mitad de las direcciones sin avisar.
 */
async function vmsDeLaRed (vpnNetworkId) {
  return db('vpn_network_vms')
    .join('vms', 'vms.id', 'vpn_network_vms.vm_id')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .where('vpn_network_vms.vpn_network_id', vpnNetworkId)
    .select('vms.id', 'vms.name', 'vms.private_ip', 'ip_pool.ip_address')
    .orderBy('vms.name')
}

/**
 * Las redes que ya no le pueden servir a nadie: su dueño sigue siendo de prueba
 * y se quedo SIN NINGUNA VM.
 *
 * Este predicado autoriza un borrado irreversible -- se destruyen los pares de
 * claves de todos los integrantes, y no hay forma de regenerar el privado de un
 * peer: esta cifrado en la fila y se va con ella-- asi que las tres condiciones
 * son deliberadamente las mas estrictas disponibles, no las mas naturales.
 *
 *   - **Sin ninguna fila en `vms`**, y no "sin VMs autorizadas". Esa segunda
 *     version parece la directa y esta mal: `POST /vpn/networks` deja crear una
 *     red VACIA a proposito -- se eligen las maquinas despues-- asi que "sin VMs
 *     autorizadas" es un estado legitimo por el que pasa toda red recien creada.
 *     Tampoco es el predicado de `vpnEligibility`, que mira `private_ip` y
 *     `admin_suspended`: alla la pregunta es si la red DEBE FUNCIONAR ahora, y la
 *     respuesta correcta a "no" es suspenderla, que se deshace. Aca la pregunta
 *     es si puede volver a servir alguna vez, y mientras al dueño le quede una
 *     maquina de cualquier tipo la respuesta es que si.
 *
 *   - **El dueño sigue siendo `is_trial`.** Parece redundante, porque llegar al
 *     borrado ya implica que nunca pago. No lo es: `created_by_trial` sobrevive a
 *     una transferencia a proposito, asi que una VM nacida en la prueba puede
 *     terminar siendo de un cliente que si paga. Sin esta condicion, el barrido
 *     le destruiria la VPN a esa persona por la PROCEDENCIA de una maquina que le
 *     regalaron.
 *
 *   - **La red no es `billing_exempt`.** Exenta es la marca de "esta no juega con
 *     las reglas de la plata" -- la infraestructura de la casa--, y una decision
 *     explicita de un administrador no la pisa un barrido automatico.
 *
 * Sin `userId` devuelve todas las del panel, que es lo que necesita el script de
 * limpieza: un solo predicado para los dos, o el dia que se agregue una excepcion
 * queda escrita en un lado nada mas.
 */
async function redesHuerfanasDeTrial ({ userId = null, trx = db } = {}) {
  const q = trx('vpn_networks')
    .join('users', 'users.id', 'vpn_networks.owner_user_id')
    .where('users.is_trial', true)
    .where('vpn_networks.billing_exempt', false)
    .whereNotExists((s) => s.select(1).from('vms')
      .whereRaw('vms.owner_user_id = vpn_networks.owner_user_id'))
    .select('vpn_networks.*')

  if (userId) q.where('vpn_networks.owner_user_id', userId)
  return q
}

module.exports = {
  eliminarRed,
  vmsDeLaRed,
  redesHuerfanasDeTrial
}
