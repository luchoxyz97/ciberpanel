'use strict'

/**
 * Tickets de soporte: hilos entre un usuario y el equipo, con adjuntos.
 *
 * ------------------------------------------------------------------------
 * EL PREFIJO `support_` NO ES DECORATIVO
 * ------------------------------------------------------------------------
 *
 * En este repo "ticket" YA significa otra cosa: `services/consoleTickets.js` son
 * vales efimeros en memoria, con 30 segundos de vida, que autentican el
 * WebSocket de la consola grafica. Una tabla `tickets` a secas obligaria a cada
 * lector a adivinar de cual se habla.
 *
 * ------------------------------------------------------------------------
 * TRES DECISIONES DE INTEGRIDAD
 * ------------------------------------------------------------------------
 *
 * 1. **`vm_id` con `SET NULL`, y un `vm_name_snapshot` al lado.**
 *    `vmProvisioning.deleteVm` borra la fila de `vms` de verdad. Con `CASCADE`,
 *    borrar una VM se llevaria puesto el historial de soporte SOBRE esa VM --
 *    justo cuando mas se lo necesita, que es cuando hay que reconstruir que paso
 *    con una maquina que ya no esta. El snapshot del nombre deja el hilo legible
 *    despues del borrado.
 *
 * 2. **`author_role` desnormalizado.** Podria derivarse del rol actual del
 *    autor, y seria un error: el hilo tiene que seguir diciendo "respuesta del
 *    soporte" despues de que esa cuenta se borre (`SET NULL`) o cambie de rol.
 *    Derivarlo haria que el historial se reescriba solo.
 *
 * 3. **Los mensajes son append-only**: `created_at` suelto, sin
 *    `timestamps(true, true)`. Un mensaje de soporte no se edita; si hiciera
 *    falta corregir algo, se escribe otro. Sin `updated_at` no hay forma de que
 *    alguien "arregle" una discusion a posteriori.
 *
 * ------------------------------------------------------------------------
 * UNA TRAMPA DE TIPOS
 * ------------------------------------------------------------------------
 *
 * `support_ticket_messages.id` es `bigIncrements`, asi que la FK que lo apunta
 * tiene que ser `bigInteger().unsigned()`. Un `integer()` contra un `BIGINT`
 * falla con errno 150 y MariaDB **no dice cual es la columna culpable**: el
 * mensaje habla de la restriccion, no del tipo.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('support_tickets', (t) => {
    t.increments('id').primary()
    t.integer('user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    // Ver decision 1.
    t.integer('vm_id').unsigned().nullable()
      .references('id').inTable('vms').onDelete('SET NULL')
    t.string('vm_name_snapshot', 64).nullable()
    t.string('subject', 160).notNullable()
    t.enu('category', ['general', 'billing', 'network', 'vm', 'abuse', 'other'], { useNative: false })
      .notNullable().defaultTo('general')
    t.enu('priority', ['low', 'normal', 'high', 'urgent'], { useNative: false })
      .notNullable().defaultTo('normal')
    t.enu('status', ['open', 'answered', 'closed'], { useNative: false })
      .notNullable().defaultTo('open')
    t.integer('assigned_admin_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    // Para ordenar la bandeja por actividad sin un MAX() sobre los mensajes.
    t.timestamp('last_message_at').notNullable().defaultTo(knex.fn.now())
    t.timestamp('closed_at').nullable()
    t.timestamps(true, true)
    t.index(['user_id', 'status'])
    t.index(['status', 'last_message_at'])
    t.index('vm_id')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('support_ticket_messages', (t) => {
    t.bigIncrements('id').primary()
    t.integer('ticket_id').unsigned().notNullable()
      .references('id').inTable('support_tickets').onDelete('CASCADE')
    t.integer('author_user_id').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')
    // Ver decision 2.
    t.enu('author_role', ['user', 'staff'], { useNative: false }).notNullable()
    t.text('body').notNullable()
    // Nota interna del equipo: NUNCA se le muestra al dueño del ticket. Es la
    // fuga mas facil de esta funcionalidad -- un `where` olvidado en cualquier
    // consulta de mensajes y el usuario lee la discusion interna-- y por eso hay
    // UNA sola funcion que lee mensajes en todo el codigo.
    t.boolean('internal_note').notNullable().defaultTo(false)
    // Append-only: ver decision 3.
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.index(['ticket_id', 'created_at'])
    t.charset(CHARSET)
    t.collate(COLLATE)
  })

  await knex.schema.createTable('support_ticket_attachments', (t) => {
    t.bigIncrements('id').primary()
    // bigInteger, no integer: ver la trampa de tipos del encabezado.
    t.bigInteger('message_id').unsigned().notNullable()
      .references('id').inTable('support_ticket_messages').onDelete('CASCADE')
    // Desnormalizado a proposito: permite resolver el control de acceso del blob
    // con UNA lectura de fila, sin join. Y de paso habilita la comprobacion
    // cruzada contra el `:id` del path, que es lo que cierra el IDOR.
    t.integer('ticket_id').unsigned().notNullable()
      .references('id').inTable('support_tickets').onDelete('CASCADE')
    t.string('filename', 160).notNullable()
    // El SNIFFEADO de los bytes, no el que declaro el cliente.
    t.string('mime_type', 64).notNullable()
    t.integer('byte_size').unsigned().notNullable()
    // Para deduplicar mas adelante y para poder verificar integridad si algun
    // dia los adjuntos se mudan a disco.
    t.string('sha256', 64).notNullable()
    t.specificType('content', 'MEDIUMBLOB').notNullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    t.index('message_id')
    t.index('ticket_id')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('support_ticket_attachments')
  await knex.schema.dropTableIfExists('support_ticket_messages')
  await knex.schema.dropTableIfExists('support_tickets')
}
