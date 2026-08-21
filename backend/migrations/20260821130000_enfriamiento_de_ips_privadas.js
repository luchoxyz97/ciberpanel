'use strict'

/**
 * La cola de enfriamiento de IPs privadas.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACE FALTA EN UN CIBER Y NO HACIA FALTA EN EL PANEL
 * ------------------------------------------------------------------------
 *
 * `allocatePrivateIp` entrega **la primera libre**. En un panel de hosting eso
 * no molestaba: una VM vive meses y su direccion se reasigna, si acaso, mucho
 * despues de que el ultimo paquete se murio solo.
 *
 * En el ciber las maquinas se reciclan cada quince minutos sobre un rango chico.
 * "La primera libre" significa que la sesion que empieza recibe, casi siempre,
 * la direccion que acaba de soltar la sesion anterior -- y hereda con ella lo que
 * haya quedado vivo en conntrack. Una conexion TCP establecida sobrevive en la
 * tabla de conntrack DIAS: las respuestas de un flujo del inquilino anterior
 * caerian adentro de la maquina de otra persona.
 *
 * ------------------------------------------------------------------------
 * DOS MEDIDAS, Y NINGUNA SOBRA
 * ------------------------------------------------------------------------
 *
 * La que resuelve el problema es el `conntrack -D` al liberar. Esta tabla es la
 * segunda: si el flush falla -- el binario no esta, el comando devuelve error--
 * o si todavia estan llegando paquetes en vuelo, el enfriamiento hace que la
 * direccion no se entregue de nuevo en el mismo minuto.
 *
 * `liberada_at` y no un booleano: lo que se necesita saber es CUANDO, para poder
 * elegir la que lleva mas tiempo fria cuando no queda ninguna virgen.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('ips_en_enfriamiento', (t) => {
    t.increments('id').primary()
    // UNIQUE: una direccion esta fria o no lo esta. Si se libera dos veces --
    // pasa: un borrado que reintenta -- se actualiza la fecha, no se duplica.
    t.string('ip', 45).notNullable().unique()
    t.timestamp('liberada_at').notNullable().defaultTo(knex.fn.now())
    // Para poder mirar el estado de UN bridge sin recorrer todo. No es FK: el
    // bridge puede borrarse y la fila sigue teniendo sentido hasta que expire.
    t.integer('network_bridge_id').unsigned().nullable()
    t.index(['liberada_at'], 'idx_enfriamiento_liberada')
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('ips_en_enfriamiento')
}
