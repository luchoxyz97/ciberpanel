'use strict'

/**
 * `users.credits` pasa de 4 a 6 decimales, los mismos que
 * `credit_transactions.amount`.
 *
 * Con el ciclo de cobro cada 5 minutos la diferencia era tolerable, pero al
 * pasar a un minuto los importes caen POR DEBAJO de la resolucion de la columna:
 * el plan mas barato son 0.006849/h, o sea **0.000114 por minuto**, y sobre un
 * `decimal(12,4)` eso se redondea a 0.0001 -- un 12% de error en cada cobro. Un
 * plan aun mas barato redondearia directamente a cero y la VM saldria gratis.
 *
 * El sintoma visible era que la suma del libro mayor dejaba de coincidir con el
 * saldo: el ledger guardaba 6 decimales y la columna aplicaba 4. Igualando las
 * escalas, `increment('credits', amount)` y la fila del libro redondean
 * exactamente igual y el invariante "suma del libro = saldo" vuelve a ser
 * exacto, que es lo unico que permite auditar el saldo.
 *
 * `balance_after` acompaña por el mismo motivo: es una foto del saldo, y con
 * menos decimales que el saldo mismo mostraria un numero que no existe.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('users', (t) => {
    t.decimal('credits', 12, 6).notNullable().defaultTo(0).alter()
  })
  await knex.schema.alterTable('credit_transactions', (t) => {
    t.decimal('balance_after', 12, 6).notNullable().alter()
  })

  // Reconciliacion de la deriva que dejo el redondeo viejo. Se corrige el LIBRO
  // contra el saldo y no al reves: el saldo es lo que el usuario tiene de
  // verdad -es lo que se le fue descontando-, mientras que la suma del ledger
  // arrastra el error de escala. Queda una fila explicita en vez de un ajuste
  // silencioso, que es justamente el punto de tener libro mayor.
  //
  // No pasa por `billing.record()` a proposito: eso volveria a mover
  // `users.credits`, y lo que hay que mover es la otra punta.
  const desfasajes = await knex('credit_transactions')
    .join('users', 'users.id', 'credit_transactions.user_id')
    .groupBy('users.id', 'users.credits')
    .select('users.id', 'users.credits')
    .sum({ ledger: 'credit_transactions.amount' })

  for (const fila of desfasajes) {
    const diferencia = Number(fila.credits) - Number(fila.ledger)
    if (Math.abs(diferencia) < 0.000001) continue

    await knex('credit_transactions').insert({
      user_id: fila.id,
      amount: Number(diferencia.toFixed(6)),
      balance_after: Number(fila.credits),
      kind: 'adjustment',
      description: 'Reconciliación: redondeo del saldo a 4 decimales antes del cobro por minuto',
      created_at: knex.fn.now()
    })
    console.log(`[migracion] usuario ${fila.id}: libro reconciliado por ${diferencia.toFixed(6)}`)
  }
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('users', (t) => {
    t.decimal('credits', 12, 4).notNullable().defaultTo(0).alter()
  })
  await knex.schema.alterTable('credit_transactions', (t) => {
    t.decimal('balance_after', 12, 4).notNullable().alter()
  })
}
