'use strict'

/**
 * El tamaño de la maquina pasa a la clase, y los planes se van.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO SOBREVIVE LA TABLA DE PLANES
 * ------------------------------------------------------------------------
 *
 * Un plan era un tamaño CON NOMBRE Y PRECIO, y servia porque el panel de
 * hosting vendia una docena de combinaciones y el cliente elegia. El ciber tiene
 * dos clases y una sola maquina; el precio se fue con los creditos, y lo que
 * quedaba era una tabla, una ruta, una pantalla de administracion y un JOIN para
 * guardar tres numeros.
 *
 * Una indireccion se gana el lugar cuando hay MUCHOS que comparten POCOS. Con
 * dos filas apuntando al mismo plan, la indireccion solo agrega un lugar donde
 * mirar. Los tres numeros viven ahora en la clase, que es donde se usan.
 *
 * El intento anterior --- `clases_de_servicio.plan_id` --- duro una migracion. Se
 * deja el rastro a proposito: es mas honesto que borrarla y fingir que no paso.
 *
 * ------------------------------------------------------------------------
 * EL ORDEN
 * ------------------------------------------------------------------------
 *
 * Primero se COPIAN los valores del plan a la clase, despues se sueltan las
 * claves foraneas y recien al final se baja la tabla. Al reves se perderian los
 * numeros o fallaria el DROP.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.integer('vcpus').unsigned().notNullable().defaultTo(2)
    t.integer('memoria_mb').unsigned().notNullable().defaultTo(2048)
    t.integer('disco_gb').unsigned().notNullable().defaultTo(20)
  })

  // Se copia lo que decia el plan, para que nada cambie de comportamiento.
  if (await knex.schema.hasColumn('clases_de_servicio', 'plan_id')) {
    const clases = await knex('clases_de_servicio').whereNotNull('plan_id')
    for (const c of clases) {
      const plan = await knex('plans').where({ id: c.plan_id }).first()
      if (!plan) continue
      await knex('clases_de_servicio').where({ id: c.id }).update({
        vcpus: plan.vcpus, memoria_mb: plan.memory_mb, disco_gb: plan.disk_gb
      })
    }
    await knex.schema.alterTable('clases_de_servicio', (t) => {
      t.dropForeign(['plan_id'])
      t.dropColumn('plan_id')
    })
  }

  if (await knex.schema.hasColumn('vms', 'plan_id')) {
    await knex.schema.alterTable('vms', (t) => {
      t.dropForeign(['plan_id'])
      t.dropColumn('plan_id')
    })
  }

  await knex.schema.dropTableIfExists('plans')
}

exports.down = async function down () {
  throw new Error('Irreversible: se borro la tabla de planes con sus datos.')
}
