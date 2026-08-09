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
 */
function olvidarVariables (templateKey) {
  return PLANTILLAS[templateKey]?.sensible ? { variables: null } : {}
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
 */
async function recuperarColgados () {
  return db('mail_queue')
    .where({ status: 'sending' })
    .where('updated_at', '<', db.raw('NOW() - INTERVAL 10 MINUTE'))
    .update({ status: 'pending', updated_at: db.fn.now() })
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
    // Marca de "en vuelo" antes de salir a la red, para que dos workers -- o el
    // worker y una corrida manual-- no manden el mismo correo dos veces.
    const tomada = await db('mail_queue')
      .where({ id: fila.id, status: 'pending' })
      .update({ status: 'sending', updated_at: db.fn.now() })
    if (!tomada) continue

    try {
      const variables = JSON.parse(fila.variables || '{}')
      const { subject, html, text } = await mailTemplates.render(fila.template_key, fila.locale, variables)
      await mailer.sendNow({ to: fila.to_email, subject, html, text })

      await db('mail_queue').where({ id: fila.id }).update({
        status: 'sent',
        sent_at: db.fn.now(),
        last_error: null,
        ...olvidarVariables(fila.template_key),
        updated_at: db.fn.now()
      })
      enviados++
    } catch (err) {
      const attempts = Number(fila.attempts) + 1
      const agotado = attempts >= config.mail.queueMaxAttempts
      await db('mail_queue').where({ id: fila.id }).update({
        status: agotado ? 'failed' : 'pending',
        attempts,
        next_attempt_at: db.raw('NOW() + INTERVAL ? SECOND', [segundosDeEspera(attempts)]),
        last_error: String(err.message || err).slice(0, 500),
        // Solo al abandonar: mientras siga reintentando las necesita para
        // renderizar. Si se abandona, ya no hay motivo para conservarlas.
        ...(agotado ? olvidarVariables(fila.template_key) : {}),
        updated_at: db.fn.now()
      })
      fallados++
      if (agotado) {
        console.error(`[mail] ${fila.template_key} para ${fila.to_email} fallo ${attempts} veces, se abandona: ${err.message}`)
      }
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
  segundosDeEspera
}
