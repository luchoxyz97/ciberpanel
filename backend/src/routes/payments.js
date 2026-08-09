'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const audit = require('../middleware/audit')
const billing = require('../services/billing')
const mercadoPago = require('../services/mercadoPago')
const networkEngine = require('../services/networkEngine')
const { authenticate, authorize, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, asyncHandler, pagination, pageMeta } = require('../utils/http')

/**
 * Recarga de saldo por el propio usuario.
 *
 * ------------------------------------------------------------------------
 * TODO LO QUE ENTRA SE RECALCULA ACA
 * ------------------------------------------------------------------------
 *
 * El cliente manda cuantos CREDITOS quiere y nada mas. El importe en pesos lo
 * calcula el servidor con el `credit_price` vigente. Aceptar el importe del
 * cliente seria dejarlo elegir cuanto paga, que es la version obvia del
 * problema; aceptar el precio del credito seria lo mismo con un paso extra.
 *
 * ------------------------------------------------------------------------
 * EL WEBHOOK Y EL DOBLE ACREDITAMIENTO
 * ------------------------------------------------------------------------
 *
 * Mercado Pago REINTENTA el mismo aviso -- por diseño, no por falla: si no
 * contestamos rapido o contestamos 500, vuelve a llamar. Con la forma obvia
 * (leer el pago, ver que esta `pending`, acreditar) dos avisos simultaneos leen
 * los dos `pending`, los dos pasan la comprobacion, y el saldo entra dos veces.
 *
 * Por eso la transicion es UN SOLO `UPDATE` condicional que la base evalua
 * atomicamente:
 *
 *   .where({ id, status: 'pending' }).update({ status: 'approved' })
 *
 * Si afecta 0 filas, no hay acreditacion. No hay ninguna ventana entre la
 * comprobacion y el efecto. Es exactamente la tecnica de `promoCodes.canjear` y
 * por el mismo motivo.
 *
 * El `UNIQUE(provider, external_id)` de la tabla cierra el otro flanco, que es
 * distinto: el UPDATE acota las ACREDITACIONES de una fila y el UNIQUE acota
 * las FILAS de un pago. Hacen falta los dos.
 *
 * ------------------------------------------------------------------------
 * EL NAVEGADOR NO ACREDITA
 * ------------------------------------------------------------------------
 *
 * Quien mueve el saldo es el webhook. La vuelta del usuario a `/creditos` es
 * solo una pantalla: puede no ocurrir nunca -- cierra la pestaña-- y puede
 * ocurrir antes que el aviso. Por eso `GET /:id` consulta el estado real contra
 * Mercado Pago cuando la fila sigue `pending`: es la red que evita que un aviso
 * perdido se transforme en un ticket de soporte.
 */

const router = express.Router()

const VER = ['payments.read.own', 'payments.read.all']

const crearSchema = z.object({
  credits: z.number().positive('errors.payments.creditsPositive')
})

function shape (row, { conDetalle = false } = {}) {
  return {
    id: row.id,
    status: row.status,
    provider: row.provider,
    credits: Number(row.credits),
    amount: Number(row.amount),
    currency: row.currency,
    credit_price: Number(row.credit_price),
    paid_at: row.paid_at,
    created_at: row.created_at,
    ...(conDetalle ? { external_id: row.external_id, user_id: row.user_id } : {})
  }
}

/**
 * El webhook va ANTES de `authenticate`: lo llama Mercado Pago, que no tiene
 * sesion. Su autorizacion es la firma HMAC, no un token del panel.
 *
 * Contesta 200 en casi todos los casos a proposito. Un 4xx o un 5xx hace que
 * Mercado Pago reintente, y reintentar no arregla un aviso que no nos
 * corresponde ni un pago que quedo rechazado: solo genera ruido. El unico
 * rechazo real es la firma invalida.
 */
router.post('/webhook/mercadopago', asyncHandler(async (req, res) => {
  // El `data.id` sale del QUERY STRING, que es de donde lo toma el manifiesto
  // de la firma. El cuerpo tambien lo trae, pero usar uno para firmar y otro
  // para buscar abre la puerta a que no sean el mismo.
  const dataId = req.query['data.id'] || req.query.id || req.body?.data?.id

  const firmaOk = mercadoPago.validarFirma({
    signature: req.get('x-signature'),
    requestId: req.get('x-request-id'),
    dataId
  })
  if (!firmaOk) {
    console.warn('[payments] webhook con firma invalida, se descarta')
    throw ApiError.unauthorized('Firma invalida')
  }

  const tipo = req.query.type || req.body?.type
  if (tipo && tipo !== 'payment') return ok(res, { ignored: true })
  if (!dataId) return ok(res, { ignored: true })

  await conciliarPago({ externalId: dataId })
  return ok(res, { received: true })
}))

/**
 * Trae el estado real del pago y lo aplica a nuestra fila. Es idempotente: se
 * la puede llamar mil veces con el mismo id y el saldo se mueve una sola vez.
 *
 * La usan el webhook y la consulta de `GET /:id`, que es lo que hace que un
 * aviso perdido se recupere solo cuando el usuario vuelve a mirar.
 */
async function conciliarPago ({ externalId = null, filaId: refId = null }) {
  // Dos caminos, y el segundo es el que salva el dia. Con `externalId` venimos
  // del webhook y sabemos exactamente que pago mirar. Sin el, el aviso NUNCA
  // llego -- lo perdio Cloudflare, lo comio un reintento, se cayo el backend-- y
  // hay que preguntarle a Mercado Pago por nuestra referencia. Sin ese segundo
  // camino, un webhook perdido deja al cliente pagado y sin saldo, y la unica
  // salida es un ticket de soporte.
  const pago = externalId
    ? await mercadoPago.consultarPago(externalId)
    : await mercadoPago.buscarPorReferencia(String(refId))
  if (!pago) return null

  // `external_reference` es el id de NUESTRA fila, y es el unico hilo confiable:
  // buscar por importe o por usuario confundiria dos recargas iguales del mismo
  // dia.
  const filaId = Number(pago.external_reference)
  if (!Number.isInteger(filaId) || filaId <= 0) {
    console.warn(`[payments] el pago ${externalId} no trae external_reference nuestro`)
    return null
  }

  const nuevo = mercadoPago.mapearEstado(pago.status)
  const fila = await db('payments').where({ id: filaId }).first()
  if (!fila) {
    console.warn(`[payments] el pago ${externalId} apunta a la fila ${filaId}, que no existe`)
    return null
  }

  // Guardar el id externo aunque el pago todavia no este aprobado: es lo que
  // permite volver a consultarlo despues sin depender del aviso.
  if (!fila.external_id) {
    await db('payments').where({ id: filaId }).update({
      external_id: String(pago.id),
      payload: JSON.stringify(pago).slice(0, 60_000),
      updated_at: db.fn.now()
    }).catch(() => { /* el UNIQUE puede saltar si otro aviso llego primero */ })
  }

  if (nuevo !== 'approved') {
    // Un pago aprobado que despues se devuelve SI cambia de estado, pero el
    // saldo no se saca solo: sacarlo podria dejar a alguien en rojo con VMs
    // corriendo. Queda para que un administrador lo ajuste a mano y viendolo.
    if (fila.status === 'pending' && nuevo !== 'pending') {
      await db('payments').where({ id: filaId, status: 'pending' }).update({ status: nuevo, updated_at: db.fn.now() })
    }
    return nuevo
  }

  // --- El unico camino que mueve dinero -------------------------------------
  let acreditado = null

  await db.transaction(async (trx) => {
    // La comprobacion Y el efecto, en una sola sentencia atomica. Ver el
    // encabezado: sin esto el reintento de Mercado Pago acredita dos veces.
    const afectadas = await trx('payments')
      .where({ id: filaId, status: 'pending' })
      .update({
        status: 'approved',
        external_id: String(pago.id),
        paid_at: trx.fn.now(),
        payload: JSON.stringify(pago).slice(0, 60_000),
        updated_at: trx.fn.now()
      })

    if (!afectadas) return // ya estaba acreditado: no se toca el saldo

    // Por `billing.record`, que es el unico camino que escribe `users.credits`.
    // Va en LA MISMA transaccion que el cambio de estado: si se separaran,
    // existiria el instante en que el pago figura aprobado y el saldo no entro.
    await billing.record(fila.user_id, {
      amount: Number(fila.credits),
      kind: 'topup',
      description: `Recarga con Mercado Pago (pago ${pago.id})`
    }, trx)

    const mov = await trx('credit_transactions')
      .where({ user_id: fila.user_id }).orderBy('id', 'desc').first()
    await trx('payments').where({ id: filaId }).update({ credit_transaction_id: mov ? mov.id : null })

    acreditado = Number(fila.credits)
  })

  if (acreditado !== null) {
    // Recargar puede sacar al usuario del rojo. `resumeIfSolvent` corre adentro
    // de `topUp`, pero aca se llamo a `record` directo -- para poder meterlo en
    // la transaccion del cambio de estado--, asi que la reanudacion se hace
    // aparte y despues de confirmar.
    const resumed = await billing.resumeIfSolvent(fila.user_id)
    if (resumed && resumed.networks && resumed.networks.length) {
      await networkEngine.syncAllRules().catch(() => {})
    }
    console.log(`[payments] acreditados ${acreditado} creditos al usuario ${fila.user_id} por el pago ${pago.id}`)
  }

  return 'approved'
}

// --- De acá para abajo, todo exige sesión -----------------------------------
router.use(authenticate)

/**
 * Que se puede comprar y a que precio. Con `enabled: false` el panel no muestra
 * la seccion, igual que hace con el registro cuando no hay SMTP.
 */
router.get('/methods', authorize('payments.create'), asyncHandler(async (_req, res) => {
  const s = await billing.getSettings()
  const precio = Number(s.credit_price)

  return ok(res, {
    // Tres condiciones y no una. Sin token no hay pasarela; con `credit_price`
    // en cero la conversion regalaria el saldo, asi que tampoco se ofrece.
    enabled: mercadoPago.isConfigured() && precio > 0,
    provider: 'mercadopago',
    credit_price: precio,
    payment_currency: s.payment_currency,
    currency: s.currency,
    currency_position: s.currency_position,
    min_credits: Number(s.min_topup_credits),
    max_credits: Number(s.max_topup_credits)
  })
}))

router.post('/', authorize('payments.create'), validate(crearSchema), asyncHandler(async (req, res) => {
  mercadoPago.assertConfigured()

  const s = await billing.getSettings()
  const precio = Number(s.credit_price)
  if (!(precio > 0)) throw ApiError.badRequestKey('errors.payments.priceNotSet')

  const creditos = Number(req.body.credits)
  const min = Number(s.min_topup_credits)
  const max = Number(s.max_topup_credits)
  if (min > 0 && creditos < min) throw ApiError.badRequestKey('errors.payments.belowMin', { min: String(min) })
  if (max > 0 && creditos > max) throw ApiError.badRequestKey('errors.payments.aboveMax', { max: String(max) })

  // El importe lo calcula el SERVIDOR. Ver el encabezado.
  const importe = Number((creditos * precio).toFixed(2))
  if (!(importe > 0)) throw ApiError.badRequestKey('errors.payments.amountTooSmall')

  const [id] = await db('payments').insert({
    user_id: req.user.id,
    provider: 'mercadopago',
    status: 'pending',
    credits: creditos,
    amount: importe,
    currency: s.payment_currency,
    // Congelado: si el precio cambia mientras esta en el checkout, recibe lo
    // que le prometio la pantalla.
    credit_price: precio
  })

  const fila = await db('payments').where({ id }).first()
  const app = await db('app_settings').where({ id: 1 }).first()

  // La URL del webhook sale de la configuracion y NUNCA de `req.get('host')`:
  // misma trampa de host header que evita el reset de contraseña. Sin
  // API_PUBLIC_URL no se crea la preferencia, porque un aviso que no llega es
  // plata cobrada sin saldo acreditado.
  const base = config.payments.mercadoPago.apiPublicUrl
  if (!base) throw ApiError.badRequestKey('errors.payments.notConfigured', { faltan: 'API_PUBLIC_URL' })

  let pref
  try {
    pref = await mercadoPago.crearPreferencia({
      payment: fila,
      user: req.user,
      panelName: (app && app.panel_name) || 'VPS Control Panel',
      notificationUrl: `${base}/api/payments/webhook/mercadopago`
    })
  } catch (err) {
    // La preferencia no se creo: la fila no sirve para nada y quedaria como un
    // "pendiente" eterno en el historial del usuario.
    await db('payments').where({ id }).del().catch(() => {})
    throw err
  }

  await db('payments').where({ id }).update({ preference_id: pref.id, updated_at: db.fn.now() })
  await audit.record(req, { action: 'payment.create', targetType: 'payment', targetId: id, details: { credits: creditos, amount: importe } })

  return created(res, { ...shape({ ...fila, preference_id: pref.id }), init_point: pref.init_point })
}))

router.get('/', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const todos = hasPermission(req.user, 'payments.read.all')
  const { page, limit, offset } = pagination(req.query)

  const base = () => {
    const q = db('payments')
    if (!todos) q.where({ user_id: req.user.id })
    return q
  }

  const rows = await base().orderBy('id', 'desc').limit(limit).offset(offset)
  const [{ total }] = await base().count({ total: 'id' })

  return ok(res, rows.map((r) => shape(r, { conDetalle: todos })), pageMeta({ page, limit }, Number(total)))
}))

router.get('/:id', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const fila = await db('payments').where({ id: Number(req.params.id) }).first()
  if (!fila) throw ApiError.notFoundKey('errors.payments.notFound', { id: req.params.id })
  if (fila.user_id !== req.user.id && !hasPermission(req.user, 'payments.read.all')) {
    throw ApiError.forbiddenKey('errors.auth.forbidden')
  }

  // La red de contencion: si el aviso se perdio, esta consulta lo recupera. El
  // usuario que vuelve de Mercado Pago cae justo acá, que es el momento en que
  // mas le importa.
  if (fila.status === 'pending' && mercadoPago.isConfigured()) {
    await conciliarPago({ externalId: fila.external_id, filaId: fila.id })
      .catch((e) => console.warn('[payments] no se pudo reconsultar:', e.message))
  }

  const fresca = await db('payments').where({ id: fila.id }).first()
  return ok(res, shape(fresca, { conDetalle: hasPermission(req.user, 'payments.read.all') }))
}))

module.exports = router
