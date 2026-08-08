'use strict'

/**
 * VPN WireGuard de acceso: redes cerradas que un usuario arma para alcanzar sus
 * propias VMs, sobre todo las que estan en NAT compartida y por diseno no son
 * alcanzables desde internet.
 *
 * Modelo: una red pertenece a UN usuario y agrupa peers. Un peer NO es una
 * cuenta del panel -- es una etiqueta ("Notebook de Juan") con su par de claves
 * y su direccion. Por eso `vpn_peers` no referencia `users`: los integrantes de
 * una VPN no inician sesion en ningun lado, solo se conectan al tunel.
 *
 * `interface` vive en la fila y no en la configuracion porque hoy todas las
 * redes comparten `wg2`, pero la decision de compartir es de escala, no de
 * arquitectura: mover una red a su propia interfaz mas adelante es cambiar esta
 * columna, no migrar la tabla.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('vpn_networks', (t) => {
    t.increments('id').primary()
    t.integer('owner_user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    t.string('name', 64).notNullable()
    // Subred asignada a la red dentro de `config.network.vpn.cidr`, ej.
    // 10.9.0.16/28. UNIQUE porque el allocator la usa como registro de lo
    // ocupado: sin eso, dos altas simultaneas se llevan la misma y el segundo
    // grupo de peers queda con direcciones que ya enruta otra red.
    t.string('subnet_cidr', 45).notNullable().unique()
    t.string('interface', 32).notNullable().defaultTo('wg2')
    t.boolean('enabled').notNullable().defaultTo(true)
    t.timestamps(true, true)
    t.index('owner_user_id')
    // Dos redes del MISMO usuario no pueden llamarse igual; dos usuarios
    // distintos si pueden repetir el nombre, que es solo una etiqueta suya.
    t.unique(['owner_user_id', 'name'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('vpn_peers', (t) => {
    t.increments('id').primary()
    t.integer('vpn_network_id').unsigned().notNullable()
      .references('id').inTable('vpn_networks').onDelete('CASCADE')
    t.string('label', 128).notNullable()
    // Las claves de WireGuard son 32 bytes en base64 = 44 caracteres exactos.
    t.string('public_key', 44).notNullable().unique()
    // Cifrada con AES-256-GCM (`services/secretBox.js`). Se conserva -- y no se
    // muestra una sola vez como las contrasenas de las VMs -- porque el pedido
    // es que el dueno pueda volver a bajar el .conf o el QR cuando quiera. El
    // cifrado es lo que evita que un volcado de la base entregue todas las VPN.
    t.text('private_key_enc').notNullable()
    t.string('address', 45).notNullable().unique()
    t.boolean('enabled').notNullable().defaultTo(true)
    // CACHE de `wg show <iface> dump`, no la verdad. Existe para que el listado
    // no lance un proceso por peer; el estado vivo lo sigue mandando el kernel.
    t.timestamp('last_handshake_at').nullable()
    t.timestamps(true, true)
    t.index('vpn_network_id')
    t.unique(['vpn_network_id', 'label'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('vpn_peers')
  await knex.schema.dropTableIfExists('vpn_networks')
}
