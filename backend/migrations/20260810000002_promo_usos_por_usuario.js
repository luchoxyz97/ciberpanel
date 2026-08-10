'use strict'

/**
 * Cuantas veces puede una misma cuenta canjear el mismo codigo.
 *
 * Hasta aca la respuesta era UNA, siempre, y no porque estuviera configurado en
 * uno: estaba escrito en el esquema. El `UNIQUE(promo_code_id, user_id)` de
 * `promo_redemptions` hacia que el segundo canje de la misma cuenta chocara
 * contra el indice y saliera por `ER_DUP_ENTRY`. No habia numero que cambiar.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON BORRAR EL UNIQUE
 * ------------------------------------------------------------------------
 *
 * Ese indice no estaba de adorno. La decision 3 de `20260808000007_promo_codes`
 * lo explica: el `UPDATE` condicional acota el TOTAL de canjes y el UNIQUE acota
 * los canjes POR CUENTA, y hacen falta los dos porque son limites distintos. El
 * `if` que `canjearAhora` hace antes del insert existe solo para dar un mensaje
 * lindo -- su propio comentario dice que "el UNIQUE es quien decide de verdad",
 * porque entre esa consulta y el insert puede entrar otro pedido de la misma
 * cuenta.
 *
 * Sacarlo a secas seria cambiar un limite que hace cumplir la base por uno que
 * hace cumplir un `if`, o sea reintroducir exactamente la condicion de carrera
 * que esa migracion se tomo el trabajo de cerrar.
 *
 * ------------------------------------------------------------------------
 * LA FORMA: UN ORDINAL POR CANJE
 * ------------------------------------------------------------------------
 *
 * `use_index` es el numero de canje de ese codigo PARA ESA CUENTA: 1 el primero,
 * 2 el segundo. Con el UNIQUE movido a las tres columnas, la garantia se
 * conserva entera: dos pedidos simultaneos de la misma cuenta cuentan los mismos
 * canjes previos, calculan el MISMO `use_index`, y uno de los dos choca contra
 * el indice igual que antes. Sigue decidiendo la base.
 *
 * Los canjes que ya existen quedan todos en 1, que es la verdad: cada uno fue el
 * primero y el unico de su cuenta.
 *
 * ------------------------------------------------------------------------
 * `max_uses_per_user`: NULL = ILIMITADO, Y EL DEFAULT ES 1
 * ------------------------------------------------------------------------
 *
 * NULL para "sin limite" y no 0, por la decision 4 de la migracion original: dos
 * valores magicos obligarian a recordar los dos en cada consulta, y la clausula
 * que se olvide de uno reparte saldo de mas sin fallar. La API acepta 0 por
 * comodidad y lo normaliza a NULL antes de guardar; en la base hay una sola
 * forma de decir ilimitado.
 *
 * El DEFAULT 1 rellena las filas que ya existen, asi que **ningun codigo ya
 * publicado cambia de significado al desplegar esto**. Abrirlos es una decision
 * de negocio y se toma de a uno desde el panel, no por una migracion.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('promo_codes', (t) => {
    t.integer('max_uses_per_user').unsigned().nullable().defaultTo(1)
  })

  await knex.schema.alterTable('promo_redemptions', (t) => {
    t.integer('use_index').unsigned().notNullable().defaultTo(1)
  })

  // EL ORDEN NO ES NEGOCIABLE, y es la misma piedra que el `down()` de la
  // migracion original ya documenta desde el otro lado.
  //
  // `promo_code_id` es la columna mas a la izquierda de los dos indices, asi que
  // MySQL usa el UNIQUE viejo para sostener la foranea a `promo_codes` y se
  // niega a soltarlo mientras sea el unico que sirve ("Cannot drop index ...:
  // needed in a foreign key constraint"). Creando el nuevo PRIMERO, la foranea
  // se apoya en el y el viejo sale sin protestar.
  await knex.schema.alterTable('promo_redemptions', (t) => {
    t.unique(['promo_code_id', 'user_id', 'use_index'])
  })
  await knex.schema.alterTable('promo_redemptions', (t) => {
    t.dropUnique(['promo_code_id', 'user_id'])
  })
}

exports.down = async function down (knex) {
  // ESTO BORRA DATOS, y no hay forma de que no lo haga: el UNIQUE viejo no entra
  // mientras exista una cuenta que canjeo el mismo codigo dos veces. Se dice
  // fuerte aca porque el sintoma sin esta linea seria una migracion que falla a
  // mitad de camino con un choque de indice, y con ella es saldo regalado que
  // desaparece del historial. Volver atras es, literalmente, volver a un mundo
  // donde esos canjes no podian existir.
  await knex('promo_redemptions').where('use_index', '>', 1).del()

  // Mismo cuidado que en el `up`, al reves: primero el indice que va a sostener
  // la foranea, despues el que se va.
  await knex.schema.alterTable('promo_redemptions', (t) => {
    t.unique(['promo_code_id', 'user_id'])
  })
  await knex.schema.alterTable('promo_redemptions', (t) => {
    t.dropUnique(['promo_code_id', 'user_id', 'use_index'])
  })

  await knex.schema.alterTable('promo_redemptions', (t) => {
    t.dropColumn('use_index')
  })
  await knex.schema.alterTable('promo_codes', (t) => {
    t.dropColumn('max_uses_per_user')
  })
}
