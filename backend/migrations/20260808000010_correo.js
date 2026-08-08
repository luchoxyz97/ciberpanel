'use strict'

/**
 * Correo saliente: plantillas editables y cola de envio.
 *
 * ------------------------------------------------------------------------
 * POR QUE HAY UNA COLA Y NO UN `await sendMail(...)` EN LA RUTA
 * ------------------------------------------------------------------------
 *
 * Tres motivos, y el segundo es el que decide:
 *
 * 1. Cloudflare corta con 524 toda respuesta HTTP que pase de 100 s, y un puerto
 *    SMTP en agujero negro consume el timeout de TCP entero antes de fallar.
 * 2. Si el envio fallara dentro de `POST /auth/register`, la fila del usuario YA
 *    EXISTE y el correo de verificacion se perdio para siempre. El reintento del
 *    usuario cae en la rama anti-enumeracion y le devuelve un 200 "listo" por un
 *    correo que nunca va a llegar: el peor modo de falla de toda la feature.
 * 3. Un fallo de correo no debe tumbar una operacion de negocio, igual que
 *    `audit.record` no lo hace.
 *
 * ------------------------------------------------------------------------
 * `variables` GUARDA DATOS, NO EL CUERPO RENDERIZADO
 * ------------------------------------------------------------------------
 *
 * Asi una plantilla corregida aplica al correo que todavia esta en cola, y la
 * fila queda chica. El costo es que esas variables incluyen el token de
 * verificacion o de reset en claro, y por eso:
 *
 *   - `expires_at` descarta la fila en vez de entregar un enlace ya muerto;
 *   - la poda borra agresivamente lo enviado;
 *   - NINGUN endpoint expone `variables`. La pantalla de diagnostico muestra
 *     destinatario, plantilla, estado, intentos y ultimo error. Nunca un boton
 *     "ver cuerpo".
 *
 * `expires_at` no es un lujo: un reintento a las 6 horas de un `password.reset`
 * con TTL de 60 minutos entrega un enlace muerto y genera un ticket de soporte.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('email_templates', (t) => {
    t.increments('id').primary()
    t.string('template_key', 64).notNullable()
    t.enu('locale', ['es', 'en'], { useNative: false }).notNullable()
    t.string('subject', 255).notNullable()
    // `text` y no `varchar`: los cuerpos con el envoltorio pasan holgadamente
    // los 64 KB de un TEXT? No -- pero un `varchar(255)` no alcanza ni para el
    // parrafo mas corto, y MEDIUMTEXT seria exagerado.
    t.text('body_html', 'mediumtext').notNullable()
    t.integer('updated_by_user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    t.timestamps(true, true)
    t.unique(['template_key', 'locale'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('mail_queue', (t) => {
    t.bigIncrements('id').primary()
    // SET NULL y no CASCADE: si se borra la cuenta, el correo de "se eliminó tu
    // cuenta" tiene que poder salir igual.
    t.integer('user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    t.string('to_email', 190).notNullable()
    t.string('template_key', 64).notNullable()
    t.enu('locale', ['es', 'en'], { useNative: false }).notNullable().defaultTo('es')
    t.text('variables').notNullable()
    t.enu('status', ['pending', 'sending', 'sent', 'failed', 'expired'], { useNative: false })
      .notNullable().defaultTo('pending')
    t.tinyint('attempts').unsigned().notNullable().defaultTo(0)
    t.timestamp('next_attempt_at').notNullable().defaultTo(knex.fn.now())
    t.timestamp('expires_at').nullable()
    t.timestamp('sent_at').nullable()
    t.string('last_error', 500).nullable()
    t.timestamps(true, true)
    // El barrido del worker: "lo pendiente que ya vencio su espera".
    t.index(['status', 'next_attempt_at'])
    // El tope por destinatario y el dedupe de avisos repetidos.
    t.index(['user_id', 'template_key', 'created_at'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('mail_queue')
  await knex.schema.dropTableIfExists('email_templates')
}
