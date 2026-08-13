'use strict'

const db = require('../db/knex')
const networkEngine = require('./networkEngine')
const vpcMembership = require('./vpcMembership')

/**
 * Baja de una red interna, entera y en un solo lugar.
 *
 * Tiene tres llamadores, igual que su gemela de la VPN: la ruta `DELETE`, el
 * barrido de VMs de prueba (`server.js`) y el script de limpieza. Copiar el
 * procedimiento habria sido copiar tambien sus precauciones, y la copia que se
 * olvida de una no falla: deja flujos vivos entre maquinas que ya no comparten
 * nada.
 *
 * ---------------------------------------------------------------------------
 * ES MAS CORTA QUE `vpnNetworks.eliminarRed`, Y LAS AUSENCIAS SON DELIBERADAS
 * ---------------------------------------------------------------------------
 *
 *   - No hay `billing.settleVpcNetwork`: la red interna es GRATIS. No agrupa
 *     ningun recurso escaso -- ni una direccion, ni una interfaz, ni un puerto--
 *     asi que no hay tarifa congelada ni `billed_until` que cerrar antes de
 *     borrar la fila.
 *   - No hay claves que destruir ni peers que sacar del kernel. Por eso este
 *     borrado, a diferencia del de una VPN, es REVERSIBLE a mano: son un nombre
 *     y una lista de ids. Eso baja el costo de equivocarse, no lo elimina.
 *   - No hay bloque que devolver a ningun rango.
 *
 * Lo que SI se conserva del molde, y el orden importa:
 *
 *   1. Se leen los miembros ANTES del `del()`. Se van por CASCADE y son la unica
 *      lista de que flujos hay que cortar.
 *   2. Se borra la fila.
 *   3. Se reconcilia el firewall: los sets de los sobrevivientes se rehacen sin
 *      las `/32` de sus ex-companeras.
 *   4. Recien ahi se cortan los flujos vivos, y solo los que dejaron de estar
 *      habilitados -- si otra red del mismo dueño sigue uniendo a dos de ellas,
 *      esa sesion es legitima y tirarla seria dano gratuito.
 *
 * Best-effort del lado del sistema, igual que `deleteVm`: la fila ya no esta, y
 * un `conntrack` que falle no puede convertir una baja consumada en un error. Lo
 * que no se haya cortado se cierra solo cuando la conexion termine; lo que NO
 * puede pasar es que se abran nuevas, y de eso se encarga el paso 3.
 */
async function eliminarRed (network) {
  const vms = await vmsDeLaRed(network.id)

  await db('vpc_networks').where({ id: network.id }).del()

  await networkEngine.syncAllRules().catch((err) => {
    console.error(`[vpc] no se pudo regenerar el firewall tras borrar la red interna ${network.name}: ${err.message}`)
  })

  await cortarLoQueDejoDeEstarHabilitado(network.owner_user_id, vms.map(v => v.private_ip))

  return { vms: vms.length }
}

/**
 * Corta los flujos entre un conjunto de maquinas, salteando los pares que TODAVIA
 * comparten alguna red interna vigente.
 *
 * Se usa desde la baja y desde el PATCH de la ruta (que puede sacar maquinas de
 * una red sin borrarla). Vive aca y no en la ruta porque los dos necesitan
 * exactamente el mismo "no cortes de mas", y tener dos versiones seria tener una
 * que se olvida.
 */
async function cortarLoQueDejoDeEstarHabilitado (ownerUserId, ips) {
  const vigentes = await vpcMembership.paresVigentes(ownerUserId)
  const aCortar = vpcMembership.paresDe(ips)
    .filter(([a, b]) => !vigentes.has(vpcMembership.clavePar(a, b)))
  if (!aCortar.length) return
  await networkEngine.cortarAccesoInterno(aCortar).catch((err) => {
    console.warn(`[vpc] no se pudieron cortar los flujos internos del usuario ${ownerUserId}: ${err.message}`)
  })
}

/**
 * Las VMs que integran una red interna, con lo justo para mostrarlas y para
 * cortarles los flujos vivos.
 *
 * Sin `ip_address`, a diferencia de la gemela de la VPN: una maquina legacy --
 * con la publica configurada adentro del huesped-- no puede ser miembro (ver
 * `vpcMembership`), asi que traer esa columna seria ofrecer una direccion que
 * nunca va a estar.
 */
async function vmsDeLaRed (vpcNetworkId, trx = db) {
  return trx('vpc_network_vms')
    .join('vms', 'vms.id', 'vpc_network_vms.vm_id')
    .where('vpc_network_vms.vpc_network_id', vpcNetworkId)
    .select('vms.id', 'vms.name', 'vms.private_ip')
    .orderBy('vms.name')
}

/**
 * Las redes internas que ya no le pueden servir a nadie: su dueño sigue siendo
 * de prueba y se quedo SIN NINGUNA VM.
 *
 * DOS condiciones y no tres, a diferencia de `vpnNetworks.redesHuerfanasDeTrial`.
 * La tercera de alla (`billing_exempt = false`) no tiene equivalente porque la
 * red interna no cuesta nada y esa columna no existe: no hay ninguna decision de
 * plata que un barrido automatico pudiera estar pisando.
 *
 * Las otras dos se conservan por los motivos exactos que documenta la version de
 * la VPN, y conviene no reinventarlos:
 *
 *   - **Sin ninguna fila en `vms`**, y no "sin maquinas elegidas". La segunda
 *     parece la directa y esta mal: una red puede nacer vacia a proposito -- se
 *     eligen las maquinas despues-- asi que "sin miembros" es un estado legitimo
 *     por el que pasa toda red recien creada.
 *   - **El dueño sigue siendo `is_trial`.** Parece redundante y no lo es:
 *     `created_by_trial` sobrevive a una transferencia a proposito, asi que una
 *     VM nacida en la prueba puede terminar siendo de un cliente que si paga. Sin
 *     esta condicion, el barrido le borraria la red a esa persona por la
 *     PROCEDENCIA de una maquina que le regalaron.
 *
 * Sin `userId` devuelve todas las del panel, que es lo que necesita el script de
 * limpieza: un solo predicado para los dos, o el dia que se agregue una excepcion
 * queda escrita en un lado nada mas.
 */
async function redesInternasHuerfanasDeTrial ({ userId = null, trx = db } = {}) {
  const q = trx('vpc_networks')
    .join('users', 'users.id', 'vpc_networks.owner_user_id')
    .where('users.is_trial', true)
    .whereNotExists((s) => s.select(1).from('vms')
      .whereRaw('vms.owner_user_id = vpc_networks.owner_user_id'))
    .select('vpc_networks.*')

  if (userId) q.where('vpc_networks.owner_user_id', userId)
  return q
}

module.exports = {
  eliminarRed,
  cortarLoQueDejoDeEstarHabilitado,
  vmsDeLaRed,
  redesInternasHuerfanasDeTrial
}
