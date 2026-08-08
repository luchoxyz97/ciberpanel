'use strict'

/**
 * Modelo de creditos y planes: reemplaza a las cuotas de recursos.
 *
 * Antes, lo que limitaba a un usuario era `user_quotas` (topes duros de vCPU,
 * RAM y disco). Ahora lo que lo limita es su saldo: una VM consume creditos por
 * hora **mientras existe**, encendida o apagada, porque el disco y la IP
 * publica siguen ocupados igual. Al llegar a cero, sus VMs se suspenden.
 *
 * `user_quotas` se elimina. No se preserva su contenido porque nunca se uso:
 * todos sus limites estaban en 0, que en aquel modelo significaba "sin tope".
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  // --- Catalogo de planes -------------------------------------------------
  await knex.schema.createTable('plans', (t) => {
    t.increments('id').primary()
    t.string('name', 64).notNullable().unique()
    t.string('description', 255).nullable()
    t.integer('vcpus').unsigned().notNullable()
    t.integer('memory_mb').unsigned().notNullable()
    t.integer('disk_gb').unsigned().notNullable()
    // 6 decimales y no 4: un plan de 5 creditos/mes son 0.006849 por hora, y
    // con 4 decimales se redondearia a 0.0068 -- un 0,7% de error compuesto
    // hora tras hora.
    t.decimal('price_per_hour', 12, 6).notNullable()
    t.boolean('enabled').notNullable().defaultTo(true)
    t.integer('sort_order').unsigned().notNullable().defaultTo(0)
    t.timestamps(true, true)
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  // --- Precios por unidad, para las VMs a medida --------------------------
  // Fila unica, mismo patron que `network_settings`. Solo aplica a las VMs sin
  // plan (las que arma un administrador con recursos arbitrarios).
  await knex.schema.createTable('billing_settings', (t) => {
    t.increments('id').primary()
    t.decimal('price_per_vcpu_hour', 12, 6).notNullable().defaultTo(0)
    t.decimal('price_per_gb_ram_hour', 12, 6).notNullable().defaultTo(0)
    t.decimal('price_per_gb_disk_hour', 12, 6).notNullable().defaultTo(0)
    t.decimal('price_per_public_ip_hour', 12, 6).notNullable().defaultTo(0)
    t.string('currency', 8).notNullable().defaultTo('créditos')
    // Al llegar a cero se suspenden las VMs del usuario. Configurable por si se
    // quiere permitir saldo negativo hasta cierto punto.
    t.decimal('suspend_below', 12, 4).notNullable().defaultTo(0)
    t.timestamps(true, true)
  })
  await knex('billing_settings').insert({ id: 1 })

  // --- Libro mayor de creditos --------------------------------------------
  // `users.credits` es el saldo; esta tabla es el porque de ese saldo. Sin ella
  // no hay forma de responder "por que me cobraron esto", que es la primera
  // pregunta que aparece cuando el saldo baja solo.
  await knex.schema.createTable('credit_transactions', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    // Firmado: negativo consume, positivo acredita.
    t.decimal('amount', 12, 6).notNullable()
    t.decimal('balance_after', 12, 4).notNullable()
    t.enu('kind', ['topup', 'charge', 'adjustment', 'refund'], { useNative: false }).notNullable()
    // Sin FK a `vms`: la VM se borra y el cargo tiene que sobrevivir, si no el
    // historial de facturacion se borraria junto con ella.
    t.integer('vm_id').unsigned().nullable()
    t.string('vm_name', 64).nullable()
    t.string('description', 255).nullable()
    t.integer('actor_user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.index(['user_id', 'id'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  // --- Columnas de facturacion en las VMs ---------------------------------
  await knex.schema.alterTable('vms', (t) => {
    t.integer('plan_id').unsigned().nullable()
      .references('id').inTable('plans').onDelete('SET NULL')
    // Tarifa CONGELADA al crear la VM. Si se leyera del plan en cada cobro, un
    // cambio de precio reescribiria retroactivamente lo que paga una VM que ya
    // estaba andando. El precio nuevo aplica a las VMs nuevas.
    t.decimal('hourly_rate', 12, 6).notNullable().defaultTo(0)
    // Instante hasta el cual esta cobrada. El motor cobra lo que va desde aca
    // hasta ahora y lo adelanta; asi un cobro que falla no pierde tiempo ni lo
    // cobra dos veces.
    t.timestamp('billed_until').nullable()
    t.index('plan_id')
  })

  // Las VMs que ya existian arrancan a cobrar desde ahora, no desde su
  // created_at: cobrarles retroactivamente dias de uso previos al sistema de
  // creditos vaciaria el saldo de sus duenos de entrada.
  await knex('vms').update({ billed_until: knex.fn.now() })

  await knex.schema.dropTableIfExists('user_quotas')
}

exports.down = async function down (knex) {
  await knex.schema.createTable('user_quotas', (t) => {
    t.integer('user_id').unsigned().primary()
      .references('id').inTable('users').onDelete('CASCADE')
    t.integer('max_vcpus').unsigned().notNullable().defaultTo(0)
    t.integer('max_memory_mb').unsigned().notNullable().defaultTo(0)
    t.integer('max_disk_gb').unsigned().notNullable().defaultTo(0)
    t.integer('max_vms').unsigned().notNullable().defaultTo(0)
    t.timestamps(true, true)
  })
  await knex.raw('INSERT INTO user_quotas (user_id) SELECT id FROM users')

  await knex.schema.alterTable('vms', (t) => {
    t.dropForeign(['plan_id'])
    t.dropColumn('plan_id')
    t.dropColumn('hourly_rate')
    t.dropColumn('billed_until')
  })
  await knex.schema.dropTableIfExists('credit_transactions')
  await knex.schema.dropTableIfExists('billing_settings')
  await knex.schema.dropTableIfExists('plans')
}
