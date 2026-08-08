'use strict'

/**
 * Carga los bridges de red conocidos hoy en el host: `wanip` (IP publica
 * dedicada) y `vmlan` (NAT compartida, el bridge por defecto).
 *
 * `vmlan` esta declarado de forma permanente en
 * /etc/network/interfaces.d/vmlan (172.20.0.1/24, MTU 1400) y no requiere
 * ningun `ifup` a mano: figura DOWN/NO-CARRIER mientras no haya ninguna VM
 * colgada y levanta sola con el primer vnetX. Ver docs/runbook-network.md.
 *
 * Idempotente: reejecutarlo resincroniza los datos sin duplicar filas.
 * Tambien reserva 1 IP publica del pool como salida NAT compartida y enlaza
 * las VMs adoptadas (managed=0) a `wanip` por `network_bridge_id`.
 */

const NAT_GATEWAY_IP = '38.244.199.186'

exports.seed = async function seed (knex) {
  // `vmlan` es el bridge por defecto: una VM nueva nace con IP privada y salida
  // NAT, sin exposicion a internet. La IP publica dedicada (`wanip`) se pide
  // explicitamente al crear la VM y se cobra aparte: son 17 IPv4 en total y no
  // se fabrican mas.
  //
  // Este `is_default` tiene que coincidir con lo que dejo la migracion
  // 20260807000009_nat_por_defecto: el `merge` de abajo incluye la columna, asi
  // que un `knex seed:run` posterior PISA lo que diga la migracion.
  const bridges = [
    { name: 'wanip', mode: 'dedicated_ip', subnet_cidr: null, gateway_ip: '10.0.0.3', mtu: 1400, nat_gateway_ip: null, is_default: false, notes: 'IP publica dedicada por VM. Se pide explicitamente al crear la VM y se cobra aparte.' },
    { name: 'vmlan', mode: 'nat_shared', subnet_cidr: '172.20.0.0/24', gateway_ip: '172.20.0.1', mtu: 1400, nat_gateway_ip: NAT_GATEWAY_IP, is_default: true, notes: 'NAT compartida por VPN. Bridge por defecto: IP privada + salida SNAT, sin exposicion a internet.' }
  ]

  for (const b of bridges) {
    await knex('network_bridges').insert(b).onConflict('name').merge(
      ['mode', 'subnet_cidr', 'gateway_ip', 'mtu', 'nat_gateway_ip', 'is_default', 'notes']
    )
  }

  const byName = Object.fromEntries((await knex('network_bridges').select('id', 'name')).map(b => [b.name, b.id]))

  // Reservar la IP de salida NAT compartida, si esta cargada en el pool y libre.
  const natIp = await knex('ip_pool').where({ ip_address: NAT_GATEWAY_IP }).first()
  if (!natIp) {
    console.warn(`[seed] ${NAT_GATEWAY_IP} no esta en ip_pool todavia: no se pudo reservar como salida NAT`)
  } else if (natIp.status === 'assigned') {
    console.warn(`[seed] ${NAT_GATEWAY_IP} ya esta asignada a una VM: revisar manualmente antes de usarla como salida NAT`)
  } else if (natIp.status !== 'reserved') {
    await knex('ip_pool').where({ id: natIp.id }).update({
      status: 'reserved',
      notes: 'nat_shared_gateway: salida NAT compartida del bridge vmlan, no asignar a una VM',
      updated_at: knex.fn.now()
    })
    console.log(`[seed] ${NAT_GATEWAY_IP} reservada como salida NAT compartida (bridge vmlan)`)
  }

  // Las VMs ya adoptadas (Fase 1) usan IP dedicada sobre wanip: enlazarlas por FK.
  const updated = await knex('vms').where({ bridge: 'wanip' }).whereNull('network_bridge_id').update({ network_bridge_id: byName.wanip })
  console.log(`[seed] network_bridges: wanip + vmlan | VMs enlazadas a wanip: ${updated}`)
}
