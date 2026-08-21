'use strict'

/**
 * Se va la economia de creditos. El ciber cobra TIEMPO.
 *
 * ------------------------------------------------------------------------
 * QUE SE VA Y QUE SE QUEDA
 * ------------------------------------------------------------------------
 *
 * Se va todo lo que era la moneda del panel de hosting: el saldo en creditos,
 * el libro mayor, los codigos promocionales que regalaban credito, los precios
 * por vCPU/RAM/disco y la tarifa horaria de cada VM.
 *
 * **Se queda toda la administracion de maquinas**: crear, editar, apagar,
 * reinstalar, publicar plantillas y marcar una VM como sin cargo. Eso no era la
 * economia, es la herramienta, y sigue siendo la unica forma de armar las
 * imagenes del ciber.
 *
 * `vms.billing_exempt` se conserva y `vms.hourly_rate` no. No es una
 * inconsistencia: en el ciber una VM creada desde el panel NO pertenece a
 * ninguna sesion, asi que no hay reloj que la cobre --- es gratuita por
 * construccion --- pero la marca sigue expresando la INTENCION de quien la creo,
 * que es lo que distingue una maquina de trabajo de una sesion de cliente.
 */

exports.up = async function up (knex) {
  // La columna que apunta a `promo_codes` se suelta ANTES de bajar la tabla, o
  // el DROP falla por la clave foranea. Es el mismo orden que ya hizo falta con
  // `vms.ip_pool_id` y `ip_pool`.
  if (await knex.schema.hasColumn('users', 'pending_promo_code_id')) {
    await knex.schema.alterTable('users', (t) => {
      t.dropForeign(['pending_promo_code_id'])
      t.dropColumn('pending_promo_code_id')
    })
  }

  for (const t of ['promo_redemptions', 'promo_codes', 'credit_transactions']) {
    if (await knex.schema.hasTable(t)) await knex.schema.dropTable(t)
  }

  for (const [tabla, columnas] of [
    ['users', ['credits']],
    // `billed_until` y `hourly_rate` se van con el devengado; `plan_id` se queda
    // porque el plan sigue diciendo el TAMAÑO de la maquina, que es lo que un
    // administrador elige al crearla.
    ['vms', ['hourly_rate', 'billed_until']]
  ]) {
    for (const col of columnas) {
      if (await knex.schema.hasColumn(tabla, col)) {
        await knex.schema.alterTable(tabla, (t) => t.dropColumn(col))
      }
    }
  }

  // Los precios por unidad de recurso. El bloque de tiempo tiene el suyo.
  for (const col of ['price_per_vcpu_hour', 'price_per_gb_ram_hour', 'price_per_gb_disk_hour',
    'credit_price', 'min_topup_credits', 'max_topup_credits', 'suspend_below', 'price_unit']) {
    if (await knex.schema.hasColumn('billing_settings', col)) {
      await knex.schema.alterTable('billing_settings', (t) => t.dropColumn(col))
    }
  }

  // Los precios de los planes: el plan pasa a describir SOLO el tamaño.
  for (const col of ['price_per_hour', 'trial_allowed']) {
    if (await knex.schema.hasColumn('plans', col)) {
      await knex.schema.alterTable('plans', (t) => t.dropColumn(col))
    }
  }

  // `payments.credits` y su precio congelado: lo que se compra son bloques.
  for (const col of ['credits', 'credit_price', 'credit_transaction_id']) {
    if (await knex.schema.hasColumn('payments', col)) {
      await knex.schema.alterTable('payments', (t) => t.dropColumn(col))
    }
  }
}

/** Irreversible: se borran tablas con sus datos. Para volver, un respaldo. */
exports.down = async function down () {
  throw new Error('Irreversible: esta migracion borra tablas y sus datos.')
}
