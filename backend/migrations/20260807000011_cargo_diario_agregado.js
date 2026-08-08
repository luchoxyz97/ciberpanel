'use strict'

/**
 * El ciclo de cobro pasa de 5 minutos a 1 minuto, y para que el libro mayor no
 * explote los cargos de una VM se acumulan en UNA fila por dia.
 *
 * Con una fila por ciclo, un minuto son 1440 filas por VM por dia -medio millon
 * al año por VM- y la pantalla de Movimientos deja de servir para lo unico que
 * sirve, que es entender por que se movio el saldo. Agregando por dia, el
 * usuario ve "el consumo de hoy de esta VM" y el numero crece mientras el dia
 * pasa.
 *
 * Dos detalles del diseño:
 *
 * 1. `period_date` es NULLABLE y solo lo llenan los cargos. Las recargas y los
 *    ajustes van en NULL, y MariaDB trata los NULL como DISTINTOS dentro de un
 *    UNIQUE: dos recargas del mismo usuario el mismo dia siguen siendo dos
 *    filas, que es lo correcto -cada una es un evento con su motivo-. El UNIQUE
 *    solo colapsa lo que tiene sentido colapsar.
 *
 * 2. `updated_at` existe para poder ORDENAR. `balance_after` de una fila
 *    agregada es el saldo tras su ULTIMO cargo, no tras el primero; si el libro
 *    siguiera ordenandose por `id`, la fila del dia quedaria clavada en la
 *    posicion de su creacion mostrando un saldo posterior al de las filas que
 *    tiene encima. Ordenando por `COALESCE(updated_at, created_at)` la fila
 *    flota mientras devenga y se asienta cuando el dia termina.
 *
 * Las filas que ya existen quedan con `period_date` en NULL: nunca se agregan
 * con nada y el historico se lee igual que antes.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('credit_transactions', (t) => {
    t.date('period_date').nullable()
    t.timestamp('updated_at').nullable()
    t.unique(['user_id', 'vm_id', 'kind', 'period_date'], 'credit_transactions_periodo_unique')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('credit_transactions', (t) => {
    t.dropUnique(['user_id', 'vm_id', 'kind', 'period_date'], 'credit_transactions_periodo_unique')
    t.dropColumn('period_date')
    t.dropColumn('updated_at')
  })
}
