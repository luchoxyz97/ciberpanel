'use strict'

/**
 * Codigos promocionales: saldo de regalo para cuentas nuevas, con el monto que
 * decide quien crea el codigo.
 *
 * Se eligio esto en vez de un unico "saldo promocional" global con interruptor
 * porque un monto unico no permite una campaña distinta por canal ni saber cual
 * trajo gente: con codigos, `promo_redemptions` responde las dos cosas sin
 * instrumentar nada mas.
 *
 * CUATRO DECISIONES:
 *
 * 1. **`code_text` es una copia deliberada del codigo en cada canje.** El pedido
 *    incluye poder BORRAR codigos, y con una FK a secas el borrado se llevaria
 *    puesto el historial: quedarian recargas promocionales en el libro mayor sin
 *    forma de saber de que campaña salieron. Mismo criterio que
 *    `credit_transactions.vm_name`, que guarda el nombre sin FK "para que el
 *    cargo sobreviva al borrado de la VM". Por eso la FK es SET NULL y al lado
 *    va el texto.
 *
 * 2. **`uses_count` en la fila del codigo, y no un COUNT() sobre los canjes.**
 *    No es desnormalizacion por velocidad: es lo que permite que el tope lo haga
 *    cumplir la base con un solo UPDATE condicional
 *    (`WHERE uses_count < max_uses` + `increment`). Un `SELECT COUNT(*)` seguido
 *    de un INSERT es una condicion de carrera, y un codigo publicado en redes
 *    recibe canjes simultaneos por definicion: se entregarian mas canjes que el
 *    tope y nadie se enteraria hasta ver el saldo regalado.
 *
 * 3. **`UNIQUE(promo_code_id, user_id)`**: el mismo codigo no se canjea dos veces
 *    en la misma cuenta. Es la segunda mitad de lo anterior -- el UPDATE
 *    condicional acota el TOTAL, este UNIQUE acota POR CUENTA-- y hace falta
 *    porque son dos limites distintos. Choca con `ER_DUP_ENTRY`, que
 *    `errorHandler` ya traduce a 409.
 *
 * 4. **`max_uses` y `expires_at` NULLABLE = sin limite.** Un 0 o una fecha
 *    centinela obligarian a recordar cual es el valor magico en cada consulta;
 *    NULL se lee solo en `whereNull(...).orWhere(...)`.
 *
 * El codigo se guarda en MAYUSCULAS. La collation de la tabla es
 * `utf8mb4_unicode_ci`, o sea case-insensitive, asi que `verano25` y `VERANO25`
 * ya chocan en el UNIQUE como corresponde; normalizar igual es para que el
 * listado se vea prolijo y para no depender de una propiedad de la collation que
 * la proxima tabla podria no heredar (en esta base ya conviven tres).
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('promo_codes', (t) => {
    t.increments('id').primary()
    t.string('code', 32).notNullable().unique()
    // Lo que suma a la cuenta. Lo elige quien crea el codigo, no hay global.
    t.decimal('credits', 12, 6).notNullable()
    t.string('description', 255).nullable()
    t.boolean('enabled').notNullable().defaultTo(true)
    // NULL = ilimitado. Ver decision 4.
    t.integer('max_uses').unsigned().nullable()
    t.integer('uses_count').unsigned().notNullable().defaultTo(0)
    t.timestamp('expires_at').nullable()
    t.integer('created_by_user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    t.timestamps(true, true)
    t.index('enabled')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('promo_redemptions', (t) => {
    t.bigIncrements('id').primary()
    // SET NULL + copia del texto: ver decision 1.
    t.integer('promo_code_id').unsigned().nullable()
      .references('id').inTable('promo_codes').onDelete('SET NULL')
    t.string('code_text', 32).notNullable()
    t.integer('user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    // Lo que se acredito DE VERDAD, no lo que el codigo decia al crearse: si
    // mañana le cambian el monto, este canje sigue contando lo que entrego.
    t.decimal('credits', 12, 6).notNullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.unique(['promo_code_id', 'user_id'])
    t.index('user_id')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.alterTable('users', (t) => {
    // Que codigo pidio en el alta. Se guarda al registrarse y se canjea recien
    // al verificar el correo: acreditar antes dejaria que un script queme una
    // campaña entera con mil cuentas que nunca verifica.
    t.integer('pending_promo_code_id').unsigned().nullable()
      .references('id').inTable('promo_codes').onDelete('SET NULL')
  })
}

exports.down = async function down (knex) {
  // La FK va PRIMERO y en su propio alterTable. MySQL crea un indice para
  // sostener la foranea y se niega a soltar la columna mientras ese indice siga
  // en uso ("Cannot drop index ...: needed in a foreign key constraint"), asi
  // que meter las dos operaciones en el mismo `alterTable` falla igual: knex las
  // manda en una sola sentencia y el motor las evalua junto.
  await knex.schema.alterTable('users', (t) => {
    t.dropForeign('pending_promo_code_id')
  })
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('pending_promo_code_id')
  })
  await knex.schema.dropTableIfExists('promo_redemptions')
  await knex.schema.dropTableIfExists('promo_codes')
}
