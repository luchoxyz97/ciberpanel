'use strict'

const config = require('../src/config')

/**
 * El unico bridge del ciber.
 *
 * ------------------------------------------------------------------------
 * UNO SOLO, Y POR QUE
 * ------------------------------------------------------------------------
 *
 * El panel de hosting tenia dos: `vmlan` (NAT compartida) y `wanip` (una IP
 * publica dedicada por VM). El segundo se fue entero con la poda --- el ciber no
 * publica un solo puerto ni entrega direcciones publicas ---, y con el se fueron
 * el pool de IPs y el ABM de bridges. Queda una sola red y no se administra
 * desde ninguna pantalla: es topologia del host, no una decision de producto.
 *
 * `ciberlan` esta declarado de forma permanente en el host (ver
 * `deploy/network/`) y no necesita ningun `ifup` a mano: figura DOWN mientras no
 * haya ninguna VM colgada y levanta solo con el primer vnetX.
 *
 * El nombre y la subred salen de la configuracion y no estan escritos aca: si
 * alguna vez cambian, tienen que cambiar en UN lugar. Es el mismo renglon que
 * `nftGenerator` usa para armar el masquerade, y dos fuentes para ese dato es
 * como se termina con reglas que apuntan a un bridge que no existe.
 *
 * Idempotente: reejecutarlo resincroniza los datos sin duplicar filas.
 */
exports.seed = async function seed (knex) {
  const nombre = config.infra.bridge

  await knex('network_bridges').insert({
    name: nombre,
    mode: 'nat_shared',
    subnet_cidr: config.infra.subnet,
    gateway_ip: config.infra.gateway,
    mtu: config.infra.mtu,
    // Con que direccion sale el ciber. Va en el `merge` a proposito: si el valor
    // viviera solo en la base, la proxima corrida del seed --- que es parte del
    // despliegue --- lo dejaria en null y las maquinas se quedarian sin internet
    // sin que nadie tocara nada. La fuente de verdad es `VM_SALIDA_IP`.
    nat_gateway_ip: config.infra.salidaIp,
    is_default: true,
    notes: 'La red del ciber. Salida a internet por NAT y nada mas: una PC no alcanza a otra (ver el aislamiento del puerto en libvirtXml).'
  }).onConflict('name').merge(['mode', 'subnet_cidr', 'gateway_ip', 'mtu', 'nat_gateway_ip', 'is_default', 'notes'])

  console.log(`[seed] network_bridges: ${nombre} (${config.infra.subnet})`)
}
