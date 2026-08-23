'use strict'

/**
 * El tamano de la maquina, por PLANTILLA y por clase.
 *
 * ---------------------------------------------------------------------------
 * QUE PROBLEMA RESUELVE
 * ---------------------------------------------------------------------------
 *
 * Hasta aca el tamano de cada sesion lo decidia SOLO la clase de servicio:
 * gratis daba 2 vCPU / 4 GB / 40 GB y paga tambien, sin importar que se
 * prendiera. Eso mete a dos maquinas muy distintas en el mismo molde: un
 * Windows 11 con 2 GB no arranca, y un XFCE sobre Debian con 8 GB es hierro del
 * host regalado.
 *
 * Y no alcanza con moverlo a la plantilla, porque la respuesta correcta depende
 * de LAS DOS COSAS: el mismo Windows tiene que dar menos en la sesion gratis
 * que en la paga --- si es que se ofrece gratis ---. Es una tabla de dos
 * entradas, y por eso es una tabla.
 *
 * ---------------------------------------------------------------------------
 * NO HAY FILAS OBLIGATORIAS
 * ---------------------------------------------------------------------------
 *
 * Una plantilla sin fila para una clase usa el tamano de la clase, que es
 * exactamente lo que hacia antes. Asi que esta migracion no cambia el
 * comportamiento de nada de lo que ya existe: agrega la posibilidad de decir
 * otra cosa, plantilla por plantilla.
 *
 * `disco_gb` ademas tiene un piso que no es negociable y que el codigo valida
 * aparte: un clon NUNCA puede ser mas chico que el `min_disk_gb` de su imagen,
 * porque el disco se copia por encima del original.
 */

exports.up = async function up (knex) {
  const existe = await knex.schema.hasTable('planes_de_plantilla')
  if (existe) return

  await knex.schema.createTable('planes_de_plantilla', (t) => {
    t.increments('id').primary()
    t.integer('template_id').unsigned().notNullable()
    t.integer('clase_id').unsigned().notNullable()
    t.integer('vcpus').unsigned().notNullable()
    t.integer('memoria_mb').unsigned().notNullable()
    t.integer('disco_gb').unsigned().notNullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.timestamp('updated_at').notNullable().defaultTo(knex.fn.now())

    // CASCADE en las dos: un plan no tiene sentido sin su plantilla ni sin su
    // clase, y dejarlo huerfano seria dejar un tamano que nadie puede leer ni
    // borrar desde el panel.
    t.foreign('template_id').references('os_templates.id').onDelete('CASCADE')
    t.foreign('clase_id').references('clases_de_servicio.id').onDelete('CASCADE')
    t.unique(['template_id', 'clase_id'], 'plan_unico_por_plantilla_y_clase')
    t.index(['clase_id'])
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('planes_de_plantilla')
}
