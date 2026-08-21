'use strict'

/**
 * Cada clase de servicio dice CON QUE MAQUINA atiende.
 *
 * ------------------------------------------------------------------------
 * EL TAMAÑO ESTABA ESCRITO EN EL CODIGO
 * ------------------------------------------------------------------------
 *
 * `presupuesto.TAMANIO_NOMINAL` tenia 2 vCPU y 2 GB fijos, y `sesiones.entregar`
 * los pasaba tal cual al alta. O sea que el tamaño de la maquina que recibe un
 * cliente --- una de las decisiones mas importantes del producto, porque define
 * cuantas sesiones entran en el host --- no se podia cambiar sin tocar codigo y
 * desplegar.
 *
 * Ahora sale de un PLAN, que es exactamente lo que un plan siempre fue: un
 * tamaño con nombre. Es la reutilizacion honesta de la tabla que quedo del panel
 * de hosting -- ahi describia el tamaño Y el precio; aca solo el tamaño, porque
 * lo que se cobra es tiempo.
 *
 * ------------------------------------------------------------------------
 * POR CLASE Y NO GLOBAL
 * ------------------------------------------------------------------------
 *
 * Va en la clase y no en un ajuste unico porque es justamente donde se diferencia
 * el producto: la clase gratis puede atender con una maquina mas chica que la
 * paga sin tocar ninguna otra cosa. Y si son iguales, apuntan al mismo plan --- lo
 * cual, con el criterio de "misma maquina para todos, lo que cambia es cuantas
 * entran a la vez", es el default correcto.
 *
 * Nullable: sin plan, el alta cae al tamaño nominal de siempre en vez de fallar.
 * Una clase sin plan configurado tiene que seguir dando sesiones.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.integer('plan_id').unsigned().nullable().references('id').inTable('plans')
      .comment('El tamaño de maquina con el que esta clase atiende')
  })

  // Un plan de arranque, si no hay ninguno. Los numeros son los que venia usando
  // el codigo, asi que nada cambia de comportamiento: solo pasa a ser editable.
  const hay = await knex('plans').first()
  if (!hay) {
    const [id] = await knex('plans').insert({
      name: 'Escritorio',
      description: 'La maquina que recibe una sesion del ciber',
      vcpus: 2,
      memory_mb: 2048,
      disk_gb: 20,
      enabled: true,
      sort_order: 1
    })
    await knex('clases_de_servicio').update({ plan_id: id })
  }
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('clases_de_servicio', (t) => {
    t.dropForeign(['plan_id'])
    t.dropColumn('plan_id')
  })
}
