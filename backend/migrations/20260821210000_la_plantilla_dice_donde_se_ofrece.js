'use strict'

/**
 * Cada imagen dice en que clase se ofrece.
 *
 * ------------------------------------------------------------------------
 * UNA SOLA COMPUERTA EN VEZ DE TRES
 * ------------------------------------------------------------------------
 *
 * Antes, que alguien pudiera pedir una maquina con Windows dependia de tres
 * cosas en tres lugares distintos: `clases_de_servicio.permite_windows`,
 * `users.windows_habilitado` y que existiera una plantilla de esa familia. Tres
 * compuertas para una sola pregunta es como se desincronizan las respuestas ---
 * y ademas ninguna de las tres se podia usar para decir "esta imagen si, esta
 * otra no", que es la pregunta que de verdad se hace quien administra.
 *
 * Ahora la decision vive donde estaba la informacion: en la imagen. Se publica
 * un escritorio y se dice donde se ofrece. Con eso:
 *
 *   - Un Windows solo para quien paga: se marca `en_paga` y listo.
 *   - Un Linux liviano para lo gratis y uno completo para lo pago: dos
 *     plantillas con marcas distintas, sin tocar una linea de codigo.
 *   - Una imagen que se esta probando: sin ninguna marca, existe y no se ofrece.
 *
 * ------------------------------------------------------------------------
 * DOS BOOLEANOS Y NO UNA TABLA DE UNION
 * ------------------------------------------------------------------------
 *
 * Con una tabla `clases_templates` esto generalizaria a N clases. Son dos, y la
 * union agregaria una tabla, un JOIN y una pantalla para expresar lo mismo. Si
 * alguna vez hay una tercera clase, convertir dos booleanos en filas es una
 * migracion de diez lineas --- y hasta entonces, dos casillas se entienden solas.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('os_templates', (t) => {
    // Arrancan en `false` a proposito: una imagen recien publicada NO se ofrece
    // hasta que alguien diga que si. El default opuesto haria que publicar una
    // imagen a medio armar la ponga en produccion sin que nadie lo decida.
    t.boolean('en_gratis').notNullable().defaultTo(false)
    t.boolean('en_paga').notNullable().defaultTo(false)
  })

  // Las que ya existen y estan habilitadas se ofrecen en las dos, que es lo que
  // hacian hasta ahora: no cambia el comportamiento de nada que ya estuviera
  // andando.
  await knex('os_templates').where({ enabled: true }).update({ en_gratis: true, en_paga: true })

  // Y se van las dos compuertas que esto reemplaza.
  for (const [tabla, col] of [['clases_de_servicio', 'permite_windows'], ['users', 'windows_habilitado']]) {
    if (await knex.schema.hasColumn(tabla, col)) {
      await knex.schema.alterTable(tabla, (t) => t.dropColumn(col))
    }
  }
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('os_templates', (t) => {
    t.dropColumn('en_gratis')
    t.dropColumn('en_paga')
  })
  await knex.schema.alterTable('clases_de_servicio', (t) => t.boolean('permite_windows').notNullable().defaultTo(false))
  await knex.schema.alterTable('users', (t) => t.boolean('windows_habilitado').notNullable().defaultTo(false))
}
