'use strict'

const hostInventory = require('../src/services/hostInventory')

/**
 * Adopta las VMs que ya existian en el host antes del panel.
 *
 * Se registran con `managed = 0`: el panel las lista y muestra su estado, pero
 * no toca su XML, su disco ni su red. La IP de cada una se deduce de la tabla
 * de vecinos del bridge, porque la configuracion vive dentro del huesped.
 */
exports.seed = async function seed (knex) {
  const owner = await knex('users')
    .join('roles', 'roles.id', 'users.role_id')
    .where('roles.slug', 'superadmin')
    .select('users.id')
    .first()
  if (!owner) throw new Error('Falta el superadmin: correr antes 02_superadmin')

  let domains
  try {
    domains = await hostInventory.inventory()
  } catch (err) {
    console.warn(`[seed] no se pudo leer libvirt (${err.message}): se omite la adopcion de VMs`)
    return
  }

  const inconsistencias = []

  // El pool vive en la base y se carga desde el panel o con
  // scripts/import-ips.js. Si esta vacio, las VMs se adoptan igual pero sin IP
  // asociada; conviene cargarlo primero para que queden enlazadas.
  const [{ total: ipsEnPool }] = await knex('ip_pool').count({ total: 'id' })
  if (Number(ipsEnPool) === 0) {
    console.warn('[seed] el pool de IPs esta vacio: las VMs se adoptaran sin IP.')
    console.warn('[seed] cargalo primero con: npm run ips:import -- --from-wireguard --apply')
  }

  for (const d of domains) {
    if (await knex('vms').where({ libvirt_uuid: d.libvirt_uuid }).first()) {
      console.log(`[seed] VM ${d.name} ya registrada, no se toca`)
      continue
    }

    // Solo se enlaza la IP si ademas figura en el pool de la base. Si la VM usa
    // una IP que el pool no conoce, se anota como inconsistencia y no se
    // inventa nada: darla de alta es una decision del administrador.
    let ipRow = null
    if (d.observed_ip) {
      ipRow = await knex('ip_pool').where({ ip_address: d.observed_ip }).first()
      if (!ipRow) {
        inconsistencias.push(`${d.name} usa ${d.observed_ip}, que no figura en el pool`)
      } else if (ipRow.status === 'assigned') {
        inconsistencias.push(`${d.name} usa ${d.observed_ip}, ya asignada a otra VM`)
        ipRow = null
      }
    } else {
      inconsistencias.push(`${d.name} no tiene IP observable (apagada o sin trafico reciente)`)
    }

    await knex.transaction(async (trx) => {
      const [vmId] = await trx('vms').insert({
        libvirt_uuid: d.libvirt_uuid,
        name: d.name,
        owner_user_id: owner.id,
        template_id: null,
        vcpus: d.vcpus,
        memory_mb: d.memory_mb,
        disk_gb: d.disk_gb || 0,
        ip_pool_id: ipRow ? ipRow.id : null,
        mac_address: d.mac_address,
        bridge: d.bridge || 'wanip',
        spice_port: d.spice_port,
        managed: false,
        last_known_state: d.state,
        state_synced_at: trx.fn.now()
      })

      if (ipRow) {
        await trx('ip_pool').where({ id: ipRow.id }).update({
          status: 'assigned',
          assigned_vm_id: vmId,
          updated_at: trx.fn.now()
        })
      }
    })

    console.log(`[seed] adoptada: ${d.name} (${d.vcpus} vCPU, ${d.memory_mb} MB, ${d.disk_gb} GB, ip=${d.observed_ip || 'n/d'}, estado=${d.state})`)
  }

  if (inconsistencias.length) {
    console.warn('\n[seed] inconsistencias detectadas (no se corrigio nada):')
    for (const i of inconsistencias) console.warn(`  - ${i}`)
    console.warn('')
  }
}
