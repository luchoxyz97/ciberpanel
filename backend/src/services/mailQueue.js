'use strict'

const db = require('../db/knex')
const config = require('../config')
const mailer = require('./mailer')
const mailTemplates = require('./mailTemplates')
const { PLANTILLAS } = require('../config/emailTemplates')

/**
 * Borra las variables de una fila cuya plantilla lleva un secreto en el cuerpo.
 *
 * `mail_queue.variables` guarda el JSON en claro, y para las plantillas de alta
 * eso incluye la contraseña de la VM. Conservarlo hasta que `pruneOld` pase a
 * los siete dias es una ventana larga para un secreto que ya no hace falta:
 * apenas el correo salio (o se abandono), las variables no se vuelven a usar.
 *
 * No elimina el riesgo de fondo -- la contraseña queda en el buzon del
 * destinatario para siempre, y eso no tiene mitigacion-- pero si acota la parte
 * que el panel controla.
 *
 * ------------------------------------------------------------------------
 * DOS COSAS QUE ESTA FUNCION HACIA MAL Y COSTARON CARO
 * ------------------------------------------------------------------------
 *
 * 1. **Escribia `null`, y la columna es `TEXT NOT NULL`** (ver la migracion
 *    `..._correo`). O sea que fallaba SIEMPRE, en las tres plantillas sensibles.
 * 2. **Viajaba dentro del mismo UPDATE que marcaba la fila como enviada**, asi
 *    que al fallar se llevaba puesto el marcado: la fila volvia a `pending` y el
 *    correo -- que ya habia salido-- se entregaba de nuevo.
 *
 * Por eso ahora escribe `'{}'` (el secreto desaparece igual y no hace falta
 * migrar el esquema) y corre en su PROPIA sentencia, con su propio manejo de
 * error, DESPUES de que la fila quedo terminal. Si el olvido falla se pierde la
 * mitigacion de ese correo, que es un problema chico; que falle la entrega o se
 * duplique es un problema grande.
 */
async function olvidarVariables (id, templateKey) {
  if (!PLANTILLAS[templateKey]?.sensible) return
  try {
    await db('mail_queue').where({ id }).update({ variables: '{}', updated_at: db.fn.now() })
  } catch (err) {
    console.error(`[mail] no se pudieron olvidar las variables de la fila ${id}: ${err.message}`)
  }
}

/**
 * Cola de correo saliente.
 *
 * Todos los envios del panel pasan por aca; el unico sincrono es el boton de
 * prueba de SMTP. El motivo esta en el encabezado de la migracion `..._correo`.
 *
 * ------------------------------------------------------------------------
 * `enqueue` NUNCA LANZA
 * ------------------------------------------------------------------------
 *
 * Mismo contrato que `audit.record`: encolar un correo es un efecto secundario
 * de una operacion de negocio, y que falle no puede hacer fracasar el alta de
 * una VM ni la suspension de una cuenta. Se registra por consola y se sigue.
 *
 * Tampoco se llama dentro de una transaccion cuyo fallo importe: es un INSERT
 * suelto, no participa del exito de lo que lo disparo.
 */

/** Espaciado de los reintentos: 2, 4, 8, 16... minutos. */
function segundosDeEspera (attempts) {
  return Math.min(60 * 2 ** attempts, 3600)
}

/**
 * Freno por destinatario. Es lo unico que acota el radio de explosion de un bug
 * ajeno.
 *
 * El caso concreto: el ciclo de cobro corre CADA MINUTO. Hoy no repite el aviso
 * de suspension porque `findInsolventUsers` exige `admin_suspended = 0` y
 * `suspendForDebt` la pone en 1 -- pero eso es una propiedad del codigo de hoy,
 * no una garantia. Un refactor de esas dos funciones convertiria esto en 1440
 * correos por usuario por dia y el dominio en una lista negra de la que no se
 * vuelve rapido.
 */
async function superaElTope (userId, trx = db) {
  if (!userId) return false
  const { n } = await trx('mail_queue')
    .where({ user_id: userId })
    .where('created_at', '>', trx.raw('NOW() - INTERVAL 1 HOUR'))
    .count({ n: '*' })
    .first()
  return Number(n) >= config.mail.maxPerUserPerHour
}

/**
 * Encola un correo. Devuelve el id, o `null` si no se encolo.
 *
 * `dedupeHours` evita repetir el mismo aviso a la misma persona: lo usa la
 * suspension por deuda, donde un usuario con cuatro VMs generaria cuatro avisos
 * identicos en el mismo ciclo.
 */
async function enqueue ({ userId = null, to, templateKey, locale = 'es', variables = {}, expiresInMinutes = null, dedupeHours = 0 }) {
  try {
    if (!to) {
      console.warn(`[mail] ${templateKey}: no hay destinatario, no se encola`)
      return null
    }

    if (!mailer.isConfigured()) {
      // No es un error: un panel sin SMTP configurado es un estado valido. Lo
      // que no se puede hacer es fingir que el correo salio.
      console.warn(`[mail] ${templateKey} para ${to}: SMTP sin configurar, no se encola`)
      return null
    }

    if (dedupeHours > 0 && userId) {
      const reciente = await db('mail_queue')
        .where({ user_id: userId, template_key: templateKey })
        .where('created_at', '>', db.raw('NOW() - INTERVAL ? HOUR', [dedupeHours]))
        .first()
      if (reciente) return null
    }

    if (await superaElTope(userId)) {
      console.error(`[mail] tope horario alcanzado para el usuario ${userId}: se descarta ${templateKey}`)
      return null
    }

    const [id] = await db('mail_queue').insert({
      user_id: userId,
      to_email: to,
      template_key: templateKey,
      locale: mailTemplates.LOCALES.includes(locale) ? locale : 'es',
      variables: JSON.stringify(variables || {}),
      expires_at: expiresInMinutes
        ? db.raw('NOW() + INTERVAL ? MINUTE', [expiresInMinutes])
        : null
    })
    return id
  } catch (err) {
    console.error(`[mail] no se pudo encolar ${templateKey} para ${to}: ${err.message}`)
    return null
  }
}

/**
 * Recupera las filas que quedaron en `sending` de un reinicio a mitad de envio.
 *
 * Puede duplicar un correo, y es aceptable: los tokens son de un solo uso, asi
 * que el segundo mensaje entrega un enlace que ya no sirve o que sirve igual.
 * La alternativa -- dejarlas colgadas para siempre-- pierde correos, que es peor.
 *
 * **El rescate cuenta como intento.** Antes no lo hacia, y esa omision es la que
 * convertia "puede duplicar un correo" en "lo duplica para siempre": una fila
 * que se colgaba una y otra vez no llegaba nunca al tope de `attempts`, asi que
 * cada diez minutos volvia a `pending`, se entregaba de nuevo y se volvia a
 * colgar. Contando el rescate, el ciclo tiene techo: cinco y la fila queda en
 * `failed`, donde alguien la puede mirar.
 */
async function recuperarColgados () {
  return db('mail_queue')
    .where({ status: 'sending' })
    .where('updated_at', '<', db.raw('NOW() - INTERVAL 10 MINUTE'))
    .update({
      status: db.raw('CASE WHEN attempts + 1 >= ? THEN ? ELSE ? END',
        [config.mail.queueMaxAttempts, 'failed', 'pending']),
      attempts: db.raw('attempts + 1'),
      updated_at: db.fn.now()
    })
}

/**
 * Deja terminal una fila cuyo correo YA SALIO pero cuyo registro fallo.
 *
 * `sent` y no `failed`: el estado describe que paso con el mensaje, y el mensaje
 * se entrego. `last_error` guarda por que no se pudo anotar en su momento.
 */
async function marcarEntregadoIgual (fila, err) {
  try {
    await db('mail_queue').where({ id: fila.id }).update({
      status: 'sent',
      sent_at: db.fn.now(),
      last_error: String(err.message || err).slice(0, 500),
      updated_at: db.fn.now()
    })
  } catch (err2) {
    // Ultimo recurso: la fila queda en `sending` con el correo ya entregado.
    // `recuperarColgados` la va a reintentar, pero ahora con tope.
    console.error(`[mail] la fila ${fila.id} quedo sin marcar y el correo ya salio: ${err2.message}`)
  }
}

/**
 * Procesa un correo. Devuelve `'enviado'`, `'fallado'`, o `null` si otro worker
 * se lo llevo primero.
 *
 * ------------------------------------------------------------------------
 * UN CORREO ENTREGADO NO SE REINTENTA NUNCA
 * ------------------------------------------------------------------------
 *
 * `mailer.sendNow` es el punto de no retorno: pasado ese `await`, el mensaje ya
 * esta en el buzon del destinatario y ningun error posterior lo puede deshacer.
 * Por eso `entregado` se levanta ahi mismo y el `catch` lo mira ANTES que nada.
 * Lo unico que se puede hacer con una fila que ya salio es dejarla terminal.
 *
 * No es una precaucion teorica, es la reconstruccion de un incidente real
 * (2026-08-09). `olvidarVariables` escribia `null` sobre una columna `NOT NULL`,
 * asi que el UPDATE que marcaba `sent` fallaba SIEMPRE en las plantillas
 * sensibles -- despues de haber entregado el correo--; la fila volvia a
 * `pending` y el mismo aviso de alta salia una y otra vez. Al quinto intento
 * fallaba tambien el UPDATE del `catch`, que llevaba el mismo `null`: la
 * excepcion se escapaba de `drainOnce`, la fila quedaba clavada en `sending` y
 * `recuperarColgados` la devolvia a `pending` cada diez minutos. Sin estado
 * terminal, el correo se entregaba indefinidamente -- ocho copias de un mismo
 * mensaje antes de que se cortara a mano, y camino a ~576 por dia.
 *
 * La regla que queda instalada, y que conviene no aflojar: **entre un `sendNow`
 * exitoso y el marcado como enviado no puede correr nada que pueda fallar.**
 */
async function procesarFila (fila) {
  // Marca de "en vuelo" antes de salir a la red, para que dos workers -- o el
  // worker y una corrida manual-- no manden el mismo correo dos veces.
  const tomada = await db('mail_queue')
    .where({ id: fila.id, status: 'pending' })
    .update({ status: 'sending', updated_at: db.fn.now() })
  if (!tomada) return null

  let entregado = false

  try {
    const variables = JSON.parse(fila.variables || '{}')
    const { subject, html, text } = await mailTemplates.render(fila.template_key, fila.locale, variables)
    await mailer.sendNow({ to: fila.to_email, subject, html, text })
    entregado = true

    // Lo minimo indispensable, y nada mas: el olvido de las variables va en su
    // propia sentencia, justamente para que no pueda tirar abajo este marcado.
    await db('mail_queue').where({ id: fila.id }).update({
      status: 'sent',
      sent_at: db.fn.now(),
      last_error: null,
      updated_at: db.fn.now()
    })
    await olvidarVariables(fila.id, fila.template_key)
    return 'enviado'
  } catch (err) {
    if (entregado) {
      console.error(`[mail] ${fila.template_key} para ${fila.to_email} se entrego pero no se pudo registrar: ${err.message}`)
      await marcarEntregadoIgual(fila, err)
      await olvidarVariables(fila.id, fila.template_key)
      return 'enviado'
    }

    // Recien aca es un fallo de verdad: no se pudo renderizar o el SMTP no lo
    // acepto. Nada salio, asi que reintentar es correcto.
    const attempts = Number(fila.attempts) + 1
    const agotado = attempts >= config.mail.queueMaxAttempts
    await db('mail_queue').where({ id: fila.id }).update({
      status: agotado ? 'failed' : 'pending',
      attempts,
      next_attempt_at: db.raw('NOW() + INTERVAL ? SECOND', [segundosDeEspera(attempts)]),
      last_error: String(err.message || err).slice(0, 500),
      updated_at: db.fn.now()
    })
    if (agotado) {
      // Solo al abandonar: mientras siga reintentando las necesita para
      // renderizar. Si se abandona, ya no hay motivo para conservarlas.
      await olvidarVariables(fila.id, fila.template_key)
      console.error(`[mail] ${fila.template_key} para ${fila.to_email} fallo ${attempts} veces, se abandona: ${err.message}`)
    }
    return 'fallado'
  }
}

/** Una pasada del worker. Devuelve un resumen para el log. */
async function drainOnce ({ batch = 10 } = {}) {
  if (!mailer.isConfigured()) return { skipped: true, reason: 'SMTP sin configurar' }

  await recuperarColgados()

  // Lo vencido se descarta ANTES de intentar nada: entregar un enlace muerto es
  // peor que no entregar nada, porque el usuario cree que el sistema esta roto.
  const vencidos = await db('mail_queue')
    .where({ status: 'pending' })
    .whereNotNull('expires_at')
    .where('expires_at', '<', db.fn.now())
    .update({ status: 'expired', updated_at: db.fn.now() })

  const pendientes = await db('mail_queue')
    .where({ status: 'pending' })
    .where('next_attempt_at', '<=', db.fn.now())
    .orderBy('id')
    .limit(batch)

  let enviados = 0
  let fallados = 0

  for (const fila of pendientes) {
    // Red de contencion: ninguna fila puede tirar abajo la pasada entera. Con la
    // excepcion escapandose del `for`, una fila envenenada tapaba a todas las que
    // venian atras -- y ademas se quedaba en `sending`, de donde el rescate la
    // devolvia a `pending` cada diez minutos, para siempre.
    try {
      const r = await procesarFila(fila)
      if (r === 'enviado') enviados++
      else if (r === 'fallado') fallados++
    } catch (err) {
      console.error(`[mail] la fila ${fila.id} (${fila.template_key}) no se pudo procesar: ${err.message}`)
      fallados++
    }
  }

  return { skipped: false, enviados, fallados, vencidos }
}

/**
 * Poda. Lo enviado se borra rapido porque `variables` puede contener un token;
 * lo terminado con error se conserva mas tiempo, que es cuando alguien va a
 * querer mirar `last_error`.
 */
async function pruneOld ({ sentDays = 7, terminalDays = 30 } = {}) {
  const enviados = await db('mail_queue')
    .where({ status: 'sent' })
    .where('created_at', '<', db.raw('NOW() - INTERVAL ? DAY', [sentDays]))
    .del()
  const terminados = await db('mail_queue')
    .whereIn('status', ['failed', 'expired'])
    .where('created_at', '<', db.raw('NOW() - INTERVAL ? DAY', [terminalDays]))
    .del()
  return { enviados, terminados }
}

module.exports = {
  enqueue,
  drainOnce,
  pruneOld,
  recuperarColgados,
  segundosDeEspera,
  // Exportada para el test: es donde vive la regla de "un correo entregado no se
  // reintenta nunca", y esa regla merece quedar fijada.
  procesarFila
}
