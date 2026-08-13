'use strict'

/**
 * Redes internas (VPC): que maquinas de un mismo dueno se ven entre si.
 *
 * ---------------------------------------------------------------------------
 * QUE PROBLEMA RESUELVE
 * ---------------------------------------------------------------------------
 *
 * Hasta esta migracion, el firewall armaba los origenes de confianza de cada VM
 * con las `/32` de **todas** las VMs de su dueno (`privadasPorDueno`, en
 * `services/nftGenerator.js`). O sea: dos maquinas del mismo cliente se
 * alcanzaban en TODOS los puertos, automaticamente, sin que nadie lo hubiera
 * pedido. Ser del mismo dueno no es un motivo para que una base de datos y un
 * servidor web se hablen -- lo unico que tenian en comun era haber nacido en la
 * misma cuenta.
 *
 * Desde aca el acceso entre maquinas propias es EXPLICITO: una VM nace aislada
 * y solo alcanza a las que su dueno haya puesto con ella en una red interna.
 * Las de distinto dueno no se veian antes y siguen sin verse.
 *
 * ---------------------------------------------------------------------------
 * POR QUE NO HAY `subnet_cidr` NI `interface`, A DIFERENCIA DE `vpn_networks`
 * ---------------------------------------------------------------------------
 *
 * Porque una red interna **no es una red**. Todas las maquinas siguen en la
 * misma subred del bridge, cada una con su `/32` y su `<port isolated='yes'/>`,
 * y todo su trafico sigue subiendo al host. Lo unico que esta tabla decide es
 * que `/32` entra en el set `origenes_vm<N>` de quien.
 *
 * De ahi salen dos consecuencias que conviene tener a mano antes de buscar el
 * CIDR que no esta:
 *
 *   - No hay allocator, ni bloque que reservar, ni nada que devolver a ningun
 *     rango cuando se borra una.
 *   - Es GRATIS, y por eso tampoco hay `hourly_rate`, `billed_until` ni
 *     `billing_exempt`. No hay recurso escaso que cobrar: la red interna no
 *     consume una direccion, una interfaz ni un puerto. `billing_exempt` en un
 *     recurso gratuito seria una columna que miente.
 *
 * Tampoco hay `admin_suspended`. En `vpn_networks` existe porque el cobro
 * suspende redes; aca no hay cobro, asi que nadie la escribiria nunca. El
 * kill-switch de un administrador es poner `enabled = false` con el permiso
 * `vpc.manage.all`, que es el mismo boton que ve el dueno.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('vpc_networks', (t) => {
    t.increments('id').primary()
    t.integer('owner_user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    t.string('name', 64).notNullable()
    t.boolean('enabled').notNullable().defaultTo(true)
    t.timestamps(true, true)
    t.index('owner_user_id')
    // Por dueno y no global: dos clientes distintos pueden llamarle "interna" a
    // la suya sin pisarse.
    t.unique(['owner_user_id', 'name'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('vpc_network_vms', (t) => {
    t.increments('id').primary()
    t.integer('vpc_network_id').unsigned().notNullable()
      .references('id').inTable('vpc_networks').onDelete('CASCADE')
    // CASCADE y no RESTRICT, mismo criterio que `vpn_network_vms`: borrar una VM
    // tiene que poder hacerse sin ir a limpiar a mano las redes que la
    // nombraban. La membresia no tiene sentido sin la maquina.
    t.integer('vm_id').unsigned().notNullable()
      .references('id').inTable('vms').onDelete('CASCADE')
    t.timestamps(true, true)
    t.unique(['vpc_network_id', 'vm_id'])
    t.index('vm_id')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  // -------------------------------------------------------------------------
  // BACKFILL
  // -------------------------------------------------------------------------
  //
  // Este cambio le QUITA acceso a maquinas que hoy se hablan. Que la regla nueva
  // sea la correcta no autoriza a aplicarla hacia atras: cambiarle el alcance
  // por debajo a algo que alguien ya usa es cortarle el acceso sin aviso, y sin
  // un solo error en ningun log que lo relacione con esta migracion.
  //
  // Asi que a cada dueno con dos o mas maquinas privadas se le crea UNA red con
  // exactamente el alcance que ya tenia. Lo que cambia es el DEFAULT de aca en
  // adelante: la VM que se cree manana nace aislada.
  //
  // Con 0 o 1 maquinas no se crea nada: una red de un solo miembro no habilita
  // ni un paquete (el emparejado de un elemento consigo mismo es vacio) y
  // sembrarla seria una fila en una pantalla que no explica nada.
  //
  // `private_ip` y no `network_bridge_id`: lo que decide es tener una direccion
  // privada que pueda entrar en un set, no en que bridge esta la VM. Una VM
  // legacy con la publica adentro del huesped no puede ser miembro util (ver
  // `services/vpcMembership.js`).
  const duenos = await knex('vms')
    .whereNotNull('private_ip')
    .groupBy('owner_user_id')
    .having(knex.raw('count(*) > 1'))
    .pluck('owner_user_id')

  for (const ownerUserId of duenos) {
    const [id] = await knex('vpc_networks').insert({
      owner_user_id: ownerUserId,
      name: 'Red interna'
    })
    const vmIds = await knex('vms')
      .where({ owner_user_id: ownerUserId })
      .whereNotNull('private_ip')
      .pluck('id')
    await knex('vpc_network_vms').insert(vmIds.map((vmId) => ({ vpc_network_id: id, vm_id: vmId })))
  }
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('vpc_network_vms')
  await knex.schema.dropTableIfExists('vpc_networks')
}
