'use strict'

/**
 * A que VMs llega cada red VPN.
 *
 * Hasta esta migracion el alcance era todo-o-nada: cualquier integrante de
 * cualquier red de un usuario alcanzaba TODAS sus VMs. Eso tenia una
 * consecuencia que no se ve hasta que se la busca -- **dos redes distintas del
 * mismo usuario daban exactamente el mismo acceso**, asi que separar en
 * "Contadores" y "Desarrollo" solo cambiaba con quien se agrupaba a la gente, no
 * a que llegaba cada grupo.
 *
 * La unidad de permiso es la RED, no el integrante: se autoriza una vez y todos
 * sus integrantes heredan. Con 14 integrantes por red, la alternativa serian 14
 * listas que mantener para expresar lo mismo.
 *
 * Sin filas para una red, esa red no llega a ninguna VM. Es el default correcto:
 * una red recien creada no deberia abrir nada hasta que alguien lo diga.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('vpn_network_vms', (t) => {
    t.increments('id').primary()
    t.integer('vpn_network_id').unsigned().notNullable()
      .references('id').inTable('vpn_networks').onDelete('CASCADE')
    // CASCADE y no RESTRICT: borrar una VM tiene que poder hacerse sin ir a
    // limpiar a mano las redes que la nombraban. La autorizacion no tiene
    // sentido sin la maquina.
    t.integer('vm_id').unsigned().notNullable()
      .references('id').inTable('vms').onDelete('CASCADE')
    t.timestamps(true, true)
    t.unique(['vpn_network_id', 'vm_id'])
    t.index('vm_id')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  // No hay backfill: al momento de esta migracion no existe ninguna red VPN en
  // produccion (el modulo se estreno hoy y sus datos de prueba se borraron). Si
  // hubiera habido, el backfill correcto habria sido autorizar todas las VMs del
  // dueno, que es lo que esas redes alcanzaban hasta ahora -- cambiar el alcance
  // por debajo de una VPN que alguien ya usa es cortarle el acceso sin aviso.
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('vpn_network_vms')
}
