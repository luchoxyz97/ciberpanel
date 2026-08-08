'use strict'

/**
 * Los dos indices que le faltan al ciclo de cobro.
 *
 * El ciclo corre cada minuto -- 1.440 veces por dia-- y arranca con dos
 * barridos sobre `vms` que hoy son escaneos completos: uno adelanta el
 * `billed_until` de las VMs exentas (`billing_exempt` o `hourly_rate = 0`) y el
 * otro junta las facturables (`hourly_rate <> 0`, no suspendidas, con
 * `billed_until`). El primero ademas es un UPDATE, o sea que escanea tomando
 * locks de escritura.
 *
 * Con dos VMs no cambia nada medible y por eso no urgia. Cuesta una migracion y
 * evita que el dia que la flota crezca el ciclo empiece a pelearse consigo
 * mismo, que es de los problemas mas dificiles de ver venir: no falla nada, solo
 * tarda cada vez mas.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.index(['billing_exempt', 'hourly_rate'], 'idx_vms_exentas')
    t.index(['admin_suspended', 'hourly_rate', 'billed_until'], 'idx_vms_facturables')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropIndex(['billing_exempt', 'hourly_rate'], 'idx_vms_exentas')
    t.dropIndex(['admin_suspended', 'hourly_rate', 'billed_until'], 'idx_vms_facturables')
  })
}
