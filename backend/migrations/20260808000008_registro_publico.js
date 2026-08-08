'use strict'

/**
 * Registro publico: una cuenta puede nacer sin que la cree un administrador, y
 * queda inutil hasta que su dueño demuestra que el correo es suyo.
 *
 * ------------------------------------------------------------------------
 * POR QUE `status = 'pending'` Y ADEMAS `email_verified_at`
 * ------------------------------------------------------------------------
 *
 * Parece redundante y no lo es: cada una resuelve algo que la otra no.
 *
 * `pending` en el enum es lo que hace que TODO el codigo que ya existe se
 * comporte bien sin tocarlo. Hay cinco lugares que hoy exigen `active` y que con
 * esto quedan correctos solos:
 *
 *   - `middleware/auth.js`  -- rechaza cualquier request
 *   - `routes/auth.js`      -- rechaza el login y el refresh
 *   - `server.js`           -- corta las consolas abiertas
 *   - `wgEngine.syncAllPeers`     -- saca los peers del kernel
 *   - `networkEngine.loadState`   -- saca sus subredes del firewall
 *
 * Con una columna booleana aparte habria que encontrar esos cinco y modificar
 * cada uno, y el que se olvide FALLA ABIERTO: una cuenta sin verificar operando
 * con normalidad. Con el enum falla cerrado por construccion.
 *
 * `email_verified_at` registra CUANDO y sobrevive al ciclo suspender/reactivar.
 * Sin ella, un admin que suspende y reactiva a alguien pierde el dato de que ya
 * habia verificado, y una cuenta creada a mano por un admin no podria nacer
 * `active` sin haber verificado nunca.
 *
 * ------------------------------------------------------------------------
 * EL ALTER DEL ENUM
 * ------------------------------------------------------------------------
 *
 * Va con `knex.raw('MODIFY COLUMN')` y no con `.alter()`. El `.alter()` de knex
 * regenera la columna desde cero y DESCARTA el default y el NOT NULL si no se
 * los vuelve a declarar; el sintoma seria una columna que acepta NULL en la
 * tabla de la que depende el login.
 *
 * Y el `down` hace un UPDATE ANTES de achicar el enum: MariaDB convierte a
 * cadena vacia, en silencio, los valores que dejan de existir. Sin ese UPDATE,
 * una cuenta `pending` volveria con `status = ''`, que no matchea ni `active` ni
 * `suspended` y queda en un limbo del que ninguna pantalla la saca.
 */

exports.up = async function up (knex) {
  await knex.raw(
    "ALTER TABLE users MODIFY COLUMN status ENUM('active','suspended','pending') NOT NULL DEFAULT 'active'"
  )

  await knex.schema.alterTable('users', (t) => {
    t.timestamp('email_verified_at').nullable()
    // El idioma en el que se le escribe. Vive en `users` y no en una tabla de
    // preferencias porque el motor de correo lo necesita para elegir plantilla
    // sin un join, y la cola de correo corre fuera de cualquier request.
    t.string('locale', 8).notNullable().defaultTo('es')
  })

  // Las cuentas que ya existen fueron creadas por un administrador: se las da
  // por verificadas. Dejarlas en NULL las mostraria como "sin verificar" en el
  // ABM sin que nadie pueda hacer nada al respecto.
  await knex('users').whereNull('email_verified_at').update({ email_verified_at: knex.fn.now() })

  await knex.schema.alterTable('app_settings', (t) => {
    // Arranca APAGADO. Una migracion que abra el registro de un panel en
    // produccion sin que nadie lo haya pedido no es aceptable; ademas sin SMTP
    // configurado el alta no podria completarse, asi que encenderlo solo es
    // seguro despues de cargar las credenciales y probar el envio.
    t.boolean('registration_enabled').notNullable().defaultTo(false)
    // Lista blanca de dominios de correo, separados por coma. VACIO = cualquier
    // dominio, y NO "ninguno": si borrar el campo matara el registro, el sintoma
    // seria un alta rota sin ningun mensaje que explique por que.
    t.text('allowed_email_domains').nullable()
  })

  await knex('app_settings').where({ id: 1 }).update({
    allowed_email_domains: [
      'gmail.com', 'googlemail.com',
      'outlook.com', 'outlook.es', 'hotmail.com', 'hotmail.es', 'live.com', 'msn.com',
      'yahoo.com', 'yahoo.com.ar', 'yahoo.es',
      'icloud.com', 'me.com',
      'proton.me', 'protonmail.com',
      'aol.com', 'zoho.com', 'gmx.com'
    ].join(','),
    updated_at: knex.fn.now()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.dropColumn('allowed_email_domains')
    t.dropColumn('registration_enabled')
  })

  // Antes de achicar el enum, o MariaDB las deja en ''. Ver el encabezado.
  await knex('users').where({ status: 'pending' }).update({ status: 'suspended' })

  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('locale')
    t.dropColumn('email_verified_at')
  })

  await knex.raw(
    "ALTER TABLE users MODIFY COLUMN status ENUM('active','suspended') NOT NULL DEFAULT 'active'"
  )
}
