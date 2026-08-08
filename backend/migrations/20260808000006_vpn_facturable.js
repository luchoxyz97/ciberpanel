'use strict'

/**
 * La VPN pasa a ser un recurso facturable y suspendible, como las VMs.
 *
 * Hasta acá el unico recurso que devengaba era la VM (computo + IP publica
 * dedicada), y una red VPN era gratis: reservaba un bloque del rango, escribia
 * peers en el kernel del host y no costaba nada. Con el registro publico abierto
 * eso deja de ser una generosidad y pasa a ser una via de agotamiento de
 * recursos que no cuesta un credito.
 *
 * TRES DECISIONES:
 *
 * 1. **La tarifa se congela en la red**, igual que en `vms.hourly_rate`. Cambiar
 *    el precio no reescribe lo que pagan las redes que ya existen. Es la misma
 *    regla que el panel ya le explica al usuario en la pantalla de planes, y
 *    contradecirla en el modulo de al lado seria peor que no cobrar.
 *
 * 2. **Las redes que ya existen quedan en `hourly_rate = 0`**. Se crearon cuando
 *    el servicio era gratis y nadie les prometio un precio; cobrarles
 *    retroactivamente por una migracion es exactamente lo que la regla de la
 *    tarifa congelada existe para impedir. Su `billed_until` arranca en NOW()
 *    por el mismo motivo por el que `chargeCycle` adelanta el reloj de las
 *    exentas: si quedara en NULL o en el pasado, el dia que alguien les ponga
 *    tarifa se les cobraria de golpe toda su vida.
 *
 * 3. **`admin_suspended` + `suspend_reason` y NO reusar `enabled`.** `enabled` es
 *    la voluntad del dueño: el boton "deshabilitar" de la pantalla de la red.
 *    Si el sistema la usara para suspender por deuda, al reanudar prenderia
 *    redes que el usuario habia apagado a proposito. Es el mismo par de columnas
 *    que `vms` ya tiene, y por el mismo motivo: `resumeIfSolvent` filtra por
 *    `suspend_reason` exacto para no despertar lo que suspendio una persona.
 *
 * ------------------------------------------------------------------------
 * LA PARTE DELICADA: el UNIQUE del libro mayor
 * ------------------------------------------------------------------------
 *
 * `credit_transactions` agrega los cargos en una fila por dia con el UNIQUE
 * `(user_id, vm_id, kind, period_date)`. Eso funciona hoy porque los cargos
 * SIEMPRE traen `vm_id`, y los movimientos que no deben agregarse (recargas,
 * ajustes) van con `period_date` en NULL, que MariaDB trata como distinto.
 *
 * Agregar un `vpn_network_id` NULLABLE al UNIQUE romperia el agregado de las
 * VMs en silencio: un cargo de VM tendria `vpn_network_id = NULL`, el UNIQUE
 * dejaria de aplicar y volverian las 1440 filas por VM por dia que la migracion
 * `20260807000011` vino a eliminar. El sintoma seria el de siempre: nada falla,
 * la tabla crece y la pantalla de Movimientos deja de servir.
 *
 * Por eso la clave de agregacion pasa a ser `subject_key`, un texto NOT NULL
 * (`vm:41`, `vpn:6`, o vacio para los movimientos sueltos) que nunca es NULL
 * cuando tiene que agrupar y que se lee de un vistazo en un volcado de la tabla.
 * `vpn_network_id` y `vpn_network_name` quedan como columnas informativas, sin
 * FK -- mismo criterio que `vm_id`/`vm_name`, que no la tienen a proposito para
 * que el cargo sobreviva al borrado del recurso.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vpn_networks', (t) => {
    // Congelada al crear. Ver decision 1.
    t.decimal('hourly_rate', 12, 6).notNullable().defaultTo(0)
    t.timestamp('billed_until').nullable()
    t.boolean('billing_exempt').notNullable().defaultTo(false)
    // Suspension del SERVICIO, independiente de `enabled`. Ver decision 3.
    t.boolean('admin_suspended').notNullable().defaultTo(false)
    t.string('suspend_reason', 255).nullable()
    // El barrido del ciclo filtra por estas tres, igual que `idx_vms_facturables`.
    t.index(['admin_suspended', 'hourly_rate', 'billed_until'], 'idx_vpn_facturables')
  })

  // Las redes preexistentes: tarifa 0 y reloj en hora. Ver decision 2.
  await knex('vpn_networks').update({ billed_until: knex.fn.now() })

  await knex.schema.alterTable('billing_settings', (t) => {
    // Global y no por plan: una red VPN no cuelga de ningun plan. El override
    // por plan que si tiene la IP publica existe porque la IP siempre pertenece
    // a una VM, que si tiene plan del cual heredar.
    t.decimal('price_per_vpn_network_hour', 12, 6).notNullable().defaultTo(0)
  })

  await knex.schema.alterTable('credit_transactions', (t) => {
    t.integer('vpn_network_id').unsigned().nullable()
    t.string('vpn_network_name', 64).nullable()
    t.string('subject_key', 32).notNullable().defaultTo('')
  })

  // Backfill antes de tocar el indice: las filas de cargo existentes tienen que
  // conservar su identidad de agregacion o el cargo de hoy se partiria en dos
  // filas al cambiar la clave a mitad del dia.
  await knex('credit_transactions')
    .whereNotNull('vm_id')
    .update({ subject_key: knex.raw("CONCAT('vm:', vm_id)") })

  await knex.schema.alterTable('credit_transactions', (t) => {
    t.dropUnique(['user_id', 'vm_id', 'kind', 'period_date'], 'credit_transactions_periodo_unique')
    t.unique(['user_id', 'subject_key', 'kind', 'period_date'], 'credit_transactions_periodo_unique')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('credit_transactions', (t) => {
    t.dropUnique(['user_id', 'subject_key', 'kind', 'period_date'], 'credit_transactions_periodo_unique')
  })

  // Los cargos de VPN no tienen `vm_id`, asi que al volver al UNIQUE viejo
  // quedarian todos con la misma clave (user, NULL, 'charge', fecha). Se borran
  // sus filas de libro: son cargos de una funcionalidad que este `down` esta
  // sacando, y el saldo se corrige con el ajuste de abajo para que la suma del
  // ledger siga cuadrando con `users.credits`, que es el invariante del modulo.
  const cargosVpn = await knex('credit_transactions').whereNotNull('vpn_network_id')
    .select('user_id', 'amount')
  const porUsuario = new Map()
  for (const fila of cargosVpn) {
    porUsuario.set(fila.user_id, (porUsuario.get(fila.user_id) || 0) + Number(fila.amount))
  }
  await knex('credit_transactions').whereNotNull('vpn_network_id').del()
  for (const [userId, total] of porUsuario) {
    // Se devuelve lo cobrado por la VPN: sin esto el saldo quedaria mas bajo que
    // la suma del libro y la proxima conciliacion lo marcaria como faltante.
    await knex('users').where({ id: userId }).increment('credits', -total)
  }

  await knex.schema.alterTable('credit_transactions', (t) => {
    t.unique(['user_id', 'vm_id', 'kind', 'period_date'], 'credit_transactions_periodo_unique')
    t.dropColumn('subject_key')
    t.dropColumn('vpn_network_name')
    t.dropColumn('vpn_network_id')
  })

  await knex.schema.alterTable('billing_settings', (t) => {
    t.dropColumn('price_per_vpn_network_hour')
  })

  await knex.schema.alterTable('vpn_networks', (t) => {
    t.dropIndex(['admin_suspended', 'hourly_rate', 'billed_until'], 'idx_vpn_facturables')
    t.dropColumn('suspend_reason')
    t.dropColumn('admin_suspended')
    t.dropColumn('billing_exempt')
    t.dropColumn('billed_until')
    t.dropColumn('hourly_rate')
  })
}
