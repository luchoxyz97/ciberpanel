'use strict'

const osDetect = require('../src/services/osDetect')

/**
 * Migra al panel las VMs que se habian adoptado en modo solo-lectura.
 *
 * La Fase 1 las registro con `managed = 0` deliberadamente, para no tocar
 * produccion antes de que el motor de VMs estuviera probado. Ya con Fase 2 y 3
 * andando, pasan a gestionadas: encendido, apagado, suspension, consola, red y
 * puertos operan igual que sobre cualquier VM creada por el panel.
 *
 * Que NO hace, a proposito:
 *  - no reescribe el XML del dominio (el que tienen funciona y es el que
 *    corre hoy en produccion);
 *  - no toca el disco ni genera un seed cloud-init (la configuracion de red de
 *    estas VMs vive adentro del huesped y fue puesta a mano);
 *  - no cambia su IP ni su bridge.
 *
 * Idempotente: reejecutarlo solo refresca la deteccion de SO.
 */
exports.seed = async function seed (knex) {
  const vms = await knex('vms')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .leftJoin('os_templates', 'os_templates.id', 'vms.template_id')
    .select(
      'vms.id', 'vms.name', 'vms.managed', 'vms.bridge', 'vms.network_bridge_id',
      'vms.private_ip', 'ip_pool.ip_address', 'os_templates.os_family as template_os_family'
    )

  if (!vms.length) {
    console.log('[seed] no hay VMs registradas')
    return
  }

  const bridgeByName = Object.fromEntries(
    (await knex('network_bridges').select('id', 'name')).map((b) => [b.name, b.id])
  )

  for (const vm of vms) {
    const patch = {}

    if (!vm.managed) patch.managed = true

    // Las adoptadas mas viejas pueden no tener la FK al bridge cargada.
    if (!vm.network_bridge_id && bridgeByName[vm.bridge]) {
      patch.network_bridge_id = bridgeByName[vm.bridge]
    }

    if (Object.keys(patch).length) {
      patch.updated_at = knex.fn.now()
      await knex('vms').where({ id: vm.id }).update(patch)
    }

    // Deteccion de SO: define si el panel ofrece RDP o SSH. Sin esto, las VMs
    // adoptadas (que no tienen plantilla) quedaban en 'unknown' y la UI
    // ofrecia RDP contra huespedes Linux -> "error de autenticacion".
    const host = vm.ip_address || vm.private_ip || null
    const result = await osDetect.detectAndPersist(vm, host, vm.template_os_family || null)

    console.log(
      `[seed] ${vm.name}: gestionada` +
      ` | SO=${result.family}${result.name ? ` (${result.name})` : ''}` +
      ` | acceso=${result.remotePort || 'n/d'} | via=${result.source}`
    )
  }

  const [{ total }] = await knex('vms').where({ managed: true }).count({ total: 'id' })
  console.log(`[seed] VMs gestionadas por el panel: ${total}`)
}
