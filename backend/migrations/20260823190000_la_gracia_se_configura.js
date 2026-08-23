'use strict'

/**
 * Cuanto aguanta una sesion sin que nadie la mire.
 *
 * ---------------------------------------------------------------------------
 * POR QUE DEJA DE SER UNA CONSTANTE
 * ---------------------------------------------------------------------------
 *
 * Eran tres minutos escritos en `services/sesiones.js`, y tres minutos es
 * MENOS DE LO QUE TARDA WINDOWS EN ARRANCAR. El latido sale del ping del
 * WebSocket de la consola, asi que quien pide la maquina, lee las credenciales
 * y tarda en abrir la consola pierde el turno sin haber hecho nada mal. Paso en
 * produccion: cuatro sesiones seguidas terminadas como «abandonada», tres de
 * ellas de Windows.
 *
 * La regla en si esta bien --- una maquina que nadie mira tiene que volver a la
 * fila --- y por eso no se saca: se hace configurable, que es lo que permite
 * ajustarla sin desplegar cuando cambia el parque de plantillas.
 *
 * Va por CLASE y no global: la gratis es la unica que hoy la aplica --- el
 * barrido filtra por `acredita_sobrante = false` ---, pero el numero es una
 * decision de producto por clase, igual que los minutos por sesion.
 *
 * `0` apaga la recoleccion para esa clase.
 */

exports.up = async function up (knex) {
  const existe = await knex.schema.hasColumn('clases_de_servicio', 'gracia_minutos')
  if (existe) return

  await knex.schema.alterTable('clases_de_servicio', (t) => {
    // 10 y no los 3 de antes: es lo que tarda un Windows en llegar a la
    // pantalla de inicio con margen para que la persona escriba.
    t.integer('gracia_minutos').unsigned().notNullable().defaultTo(10)
  })
}

exports.down = async function down (knex) {
  const existe = await knex.schema.hasColumn('clases_de_servicio', 'gracia_minutos')
  if (!existe) return
  await knex.schema.alterTable('clases_de_servicio', (t) => t.dropColumn('gracia_minutos'))
}
