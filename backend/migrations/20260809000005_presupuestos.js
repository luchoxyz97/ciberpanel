'use strict'

/**
 * Presupuestos: cotizar lo que algo VA a costar, antes de crearlo.
 *
 * Hasta acá el panel solo sabía decir cuánto cuesta lo que ya existe, o lo que
 * se está por crear en el instante mismo del alta. No había forma de que alguien
 * planificara un gasto -- tres máquinas y dos redes, por seis meses-- ni de que se
 * llevara el número por escrito. Eso es lo que agregan estas tres tablas.
 *
 * ------------------------------------------------------------------------
 * UN PRESUPUESTO ES UN DOCUMENTO, NO UNA CONSULTA
 * ------------------------------------------------------------------------
 *
 * Es la decisión de la que se desprenden casi todas las demás. Si el presupuesto
 * recalculara contra los precios de hoy cada vez que se abre, el PDF que el
 * cliente recibió ayer y la pantalla de hoy dirían números distintos sin que
 * nadie hubiera tocado nada. Por eso:
 *
 *   - `quotes.pricing_snapshot` congela la fila de `billing_settings` usada.
 *   - `quote_items.unit_hourly_rate` congela la tarifa de cada línea.
 *
 * Es la misma filosofía de `vms.hourly_rate` y `vpn_networks.hourly_rate`, que
 * el panel ya le explica al usuario en la pantalla de planes: cambiar un precio
 * rige para lo próximo, nunca para lo que ya estaba. Contradecirla acá sería
 * peor que no tener presupuestos.
 *
 * La consecuencia práctica: los ítems de un presupuesto guardado NO se editan.
 * Para cambiarlos se duplica, que además deja los dos documentos y hace visible
 * qué cambió.
 *
 * ------------------------------------------------------------------------
 * `kind` ES UN VARCHAR Y NO UN ENUM
 * ------------------------------------------------------------------------
 *
 * El pedido pone el énfasis en las implementaciones futuras, y acá es donde eso
 * se juega. Con un `enum`, sumar «backup», «disco extra» o «plan de soporte» al
 * catálogo de cosas cotizables sería una migración coordinada con un deploy. Con
 * un `varchar`, es una entrada en el registro de `services/cotizables.js` y nada
 * más: ni esta tabla, ni el motor de cotización, ni el informe, ni el PDF.
 *
 * El precio de esa libertad: la base no puede rechazar un `kind` inventado. No
 * es una pérdida real -- la base tampoco podría validar el `config` de cada
 * concepto, así que la regla tiene que vivir en el servicio de todas formas.
 *
 * Por lo mismo, `config` es JSON y no columnas: una tabla con `vcpus`,
 * `memory_mb`, `disk_gb` y `public_ip` obligaría a agregarle `retention_days` el
 * día del backup y `size_gb` el del disco extra, y a que todos los ítems
 * cargaran columnas nulas de conceptos que no son.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ LOS ENLACES VAN EN SU PROPIA TABLA
 * ------------------------------------------------------------------------
 *
 * El caso de uso pide que una máquina con IP privada esté enlazada a al menos
 * una red VPN. Eso se podría guardar como una lista de `ref` adentro del `config`
 * de cada ítem, y sería un error: borrar un ítem dejaría enlaces colgados
 * apuntando a algo que ya no existe, y el PDF diría «alcanza a web-1» con web-1
 * fuera del presupuesto. Con FKs en CASCADE eso no puede pasar.
 *
 * Y es genérica -- `source`/`target`/`relation` y no `vpn_item_id`/`vm_item_id`--
 * por el mismo motivo que `kind`: mañana un backup enlazado a una máquina usa
 * esta misma tabla.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('quotes', (t) => {
    t.increments('id').primary()

    // Derivado del `id` (`P-2026-000042`) y armado en la misma transacción del
    // alta. Un contador propio necesitaría un SELECT MAX adentro de la
    // transacción para no repetirse; el `id` ya es único y libre de carrera. Un
    // presupuesto no es una factura: nadie le exige una numeración sin huecos.
    t.string('number', 24).notNullable().unique()

    // CASCADE: un presupuesto no tiene sentido sin su dueño, y no hay nada acá
    // que haya que conservar después de dar de baja la cuenta.
    t.integer('owner_user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    // Quién lo tipeó. Hoy es siempre el dueño; existe para el día en que alguien
    // del equipo cotice para un cliente. SET NULL porque el documento sobrevive
    // a la baja de quien lo armó.
    t.integer('created_by_user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')

    t.string('title', 120).nullable()
    t.text('notes').nullable()

    t.enu('period_unit', ['minute', 'hour', 'day', 'month', 'year'], { useNative: false }).notNullable()
    t.integer('period_count').unsigned().notNullable()
    // Derivado de los dos de arriba, pero GUARDADO: es el multiplicador exacto
    // con el que se armó este documento. Recalcularlo dejaría el total a merced
    // de que alguien discuta el mes promedio de 730 h más adelante.
    t.decimal('period_hours', 14, 4).notNullable()

    // Snapshot: la moneda es una etiqueta editable y el documento tiene que
    // seguir diciendo la que decía.
    t.string('currency', 8).notNullable()
    t.decimal('hourly_total', 12, 6).notNullable()
    t.decimal('period_total', 14, 6).notNullable()

    // Sin estos dos, `required_credits` no se puede releer: dentro de un mes el
    // saldo ya es otro y la cifra guardada parecería un error de cálculo.
    t.decimal('balance_at_quote', 12, 6).notNullable()
    t.decimal('suspend_below_at_quote', 12, 4).notNullable()
    t.decimal('required_credits', 14, 6).notNullable()

    // La fila entera de `billing_settings` más los precios resueltos de cada
    // plan usado. Es lo que permite reimprimir el PDF idéntico dentro de un año.
    t.text('pricing_snapshot').notNullable()

    t.timestamps(true, true)
    // El listado propio, que es la consulta que más va a correr.
    t.index(['owner_user_id', 'id'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('quote_items', (t) => {
    t.increments('id').primary()
    t.integer('quote_id').unsigned().notNullable()
      .references('id').inTable('quotes').onDelete('CASCADE')

    // El identificador del ítem DENTRO del presupuesto. El cliente arma los
    // enlaces antes de que existan ids, así que necesita una referencia propia
    // que viaje en el payload. Persistirla es lo que hace que el cuerpo de
    // `/preview` y el de `POST /quotes` sean exactamente el mismo objeto, y que
    // «duplicar» sea leer y volver a postear sin traducir nada.
    t.string('ref', 32).notNullable()

    // Ver el encabezado: varchar a propósito.
    t.string('kind', 32).notNullable()
    t.string('label', 120).nullable()
    // Tres VPS iguales sin tres ítems.
    t.integer('quantity').unsigned().notNullable().defaultTo(1)

    // La configuración específica del concepto, validada por SU esquema.
    t.text('config').notNullable()

    // Tarifa de UNA unidad y de la línea entera. Se podrían recalcular desde
    // `config` + `pricing_snapshot`, pero entonces el documento dependería de
    // que el motor de dentro de seis meses interprete igual un `config` de hoy.
    t.decimal('unit_hourly_rate', 12, 6).notNullable()
    t.decimal('hourly_rate', 12, 6).notNullable()

    // Las sublíneas que produjo el cotizable (cómputo / IP pública), con CLAVES
    // de i18n y sus variables, nunca texto: si guardara «Cómputo del plan
    // Básico», el PDF en inglés diría eso mismo.
    t.text('breakdown').nullable()

    t.integer('sort_order').unsigned().notNullable().defaultTo(0)
    t.timestamps(true, true)
    t.unique(['quote_id', 'ref'])
    t.index(['quote_id', 'sort_order'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('quote_item_links', (t) => {
    t.increments('id').primary()
    // Denormalizado aunque se derive de cualquiera de los dos extremos: permite
    // traer los enlaces de un presupuesto con un `where` en vez de dos joins, y
    // es la columna contra la que el servicio verifica que los dos extremos
    // pertenezcan al MISMO presupuesto.
    t.integer('quote_id').unsigned().notNullable()
      .references('id').inTable('quotes').onDelete('CASCADE')
    t.integer('source_item_id').unsigned().notNullable()
      .references('id').inTable('quote_items').onDelete('CASCADE')
    t.integer('target_item_id').unsigned().notNullable()
      .references('id').inTable('quote_items').onDelete('CASCADE')
    // `vpn_reaches_vm` hoy. Texto y no enum, por lo mismo que `kind`.
    t.string('relation', 32).notNullable()
    t.timestamps(true, true)
    t.unique(['source_item_id', 'target_item_id', 'relation'])
    t.index('quote_id')
    t.index('target_item_id')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  // Orden inverso: los enlaces referencian ítems, y los ítems referencian el
  // presupuesto.
  await knex.schema.dropTableIfExists('quote_item_links')
  await knex.schema.dropTableIfExists('quote_items')
  await knex.schema.dropTableIfExists('quotes')
}
