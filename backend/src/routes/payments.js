'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const audit = require('../middleware/audit')
const billing = require('../services/billing')
const mercadoPago = require('../services/mercadoPago')
const networkEngine = require('../services/networkEngine')
const trialAccounts = require('../services/trialAccounts')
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
  // Uno de los dos, y no los dos: o compras un bloque de tiempo --- el camino
  // del ciber --- o cargas creditos sueltos --- el camino que quedo del panel y
  // que usa un administrador para acreditar a mano.
  credits: z.number().positive('errors.payments.creditsPositive').optional(),
  bloque_id: z.coerce.number().int().min(1).optional()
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
/*
 * `topup_mode` NO SE MIRA ACA, Y NO ES UN OLVIDO.
 *
 * Para cuando esta funcion corre, Mercado Pago YA COBRO. La bandera decide si
 * OFRECEMOS un checkout nuevo, no si honramos uno que ya se pago: filtrar aca
 * seria quedarse con la plata de alguien porque el superadmin toco un switch
 * mientras esa persona estaba en el checkout.
 *
 * Lo mismo vale para el `salirDeTrial` de mas abajo -- pago, sale del trial-- y
 * para `barrerPendientes()` y `GET /:id`, que siguen reconsultando en todos los
 * modos. Si algun dia parece que "falta cerrar el flanco" del modo manual, el
 * flanco esta cerrado en `POST /` y en ningun otro lado.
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
      .where({ id: filaId })
      // `expired` tambien, y no solo `pending`. El barrido marca vencido lo que
      // Mercado Pago ya no acepta, pero entre que caduca la preferencia y que el
      // barrido pasa hay hasta una hora: un pago hecho en ese hueco llegaria
      // contra una fila ya vencida y, filtrando solo por `pending`, este UPDATE
      // afectaria cero filas -- plata cobrada y creditos no entregados.
      //
      // No debilita el candado del doble acreditamiento: sigue siendo UNA
      // sentencia condicional atomica, y en cuanto la fila queda `approved`
      // cualquier reintento afecta cero filas igual que antes.
      .whereIn('status', ['pending', 'expired'])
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

    // LOS MINUTOS, que es lo que el cliente compro de verdad.
    //
    // Salen de `payments.minutos` --congelado al crear la preferencia-- y no del
    // bloque en vivo: si alguien cambia el precio o los minutos de un bloque
    // mientras un checkout esta abierto, lo comprado no cambia. Es la misma
    // razon por la que `vms.hourly_rate` se congela al crear la VM.
    //
    // Va en LA MISMA transaccion que el cambio de estado, por el mismo motivo
    // que la acreditacion de saldo: separarlo dejaria el instante en que el pago
    // figura aprobado y el tiempo no entro -- justo el momento en que el usuario
    // vuelve del checkout a ver si puede entrar.
    if (fila.minutos > 0) {
      await trx('users').where({ id: fila.user_id }).increment('minutos', Number(fila.minutos))
      // Y le habilita Windows. Es la puerta que describe el producto: Windows lo
      // tiene quien pago, o quien el superadmin habilite a mano. Una vez
      // habilitado no se saca solo -- que se le acabe el tiempo no lo devuelve a
      // no poder elegirlo.
      await trx('users').where({ id: fila.user_id }).update({ windows_habilitado: true })
    }

    // Este es EL pago que saca a la cuenta del trial. Va en la misma transaccion
    // por el mismo motivo: separarlo dejaria el instante "el pago entro pero la
    // cuenta sigue siendo de prueba".
    //
    // Solo lo hace un pago de la pasarela y no cualquier movimiento de saldo: una
    // recarga que carga un administrador a mano no es un pago verificado.
    await trialAccounts.salirDeTrial(fila.user_id, trx)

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

/**
 * Marca vencidos los checkouts que nadie pago.
 *
 * Sin esto la fila queda `pending` PARA SIEMPRE: quien abandona el pago se
 * encuentra el historial diciendo "pendiente" meses despues, sobre algo que ya
 * no puede pagar ni le va a cobrar nadie.
 *
 * LO IMPORTANTE ES EL ORDEN: primero se le pregunta a Mercado Pago, y recien
 * despues se vence. Nunca al reves. Esa consulta hace dos cosas a la vez --
 * rescata el pago que si se hizo y cuyo aviso se perdio, acreditandolo, y
 * confirma que el que no se hizo efectivamente no existe--, asi que el barrido
 * no puede matar un pago real. Si `conciliarPago` lo aprobo, el UPDATE de abajo
 * ya no lo encuentra `pending` y no lo toca.
 *
 * Y el vencimiento solo es honesto porque la preferencia CADUCA (ver
 * `expiration_date_to` en `mercadoPago.crearPreferencia`, con el mismo numero de
 * horas). Sin eso, la pasarela seguiria aceptando el pago de algo que nosotros
 * dimos por muerto.
 */
async function barrerPendientes () {
  if (!mercadoPago.isConfigured()) return { revisados: 0, vencidos: 0 }

  const horas = config.payments.pendingTtlHours
  // La edad se calcula EN SQL, por lo mismo que el ciclo de cobro: el driver
  // devuelve los TIMESTAMP con el desfasaje del host y restarlos en Node da tres
  // horas de mas (ver la nota 2 de `services/billing.js`).
  const viejos = await db('payments')
    .where('status', 'pending')
    .whereRaw('created_at < NOW() - INTERVAL ? HOUR', [horas])
    .select('id', 'external_id')

  let vencidos = 0
  for (const fila of viejos) {
    await conciliarPago({ externalId: fila.external_id, filaId: fila.id })
      .catch((e) => console.warn(`[payments] no se pudo reconsultar el pago ${fila.id}: ${e.message}`))

    // Condicional a proposito: si la consulta de arriba lo aprobo, lo rechazo o
    // lo cancelo, esto afecta cero filas y el estado real queda.
    vencidos += await db('payments')
      .where({ id: fila.id, status: 'pending' })
      .update({ status: 'expired', updated_at: db.fn.now() })
  }

  if (vencidos) console.log(`[payments] ${vencidos} checkout(s) sin pagar marcados vencidos`)
  return { revisados: viejos.length, vencidos }
}

// --- De acá para abajo, todo exige sesión -----------------------------------
router.use(authenticate)

/**
 * POR QUE no se puede comprar cuando no se puede, y QUE se ofrece en su lugar.
 *
 * Mismo patron que `GET /network/options`: un booleano dejo de alcanzar en
 * cuanto hubo mas de un motivo. "Este panel no cobra por pasarela" se arregla de
 * una forma completamente distinta de "falta el token" o "el precio esta en
 * cero", y el usuario no puede hacer nada con ninguno de los tres si le
 * contestamos `false` a secas.
 *
 * EL ORDEN DE LOS MOTIVOS NO ES CASUAL. `disabled` va PRIMERO porque es una
 * decision que ya tomo una persona: si el superadmin apago la pasarela,
 * contestar "falta MP_ACCESS_TOKEN" mandaria al usuario a reportar un problema
 * de configuracion que no existe. Despues la infraestructura, y al final el
 * precio.
 *
 * Los CANALES del camino manual se derivan, no se configuran. Una lista de
 * canales guardada en la base puede quedar apuntando a un correo que ya nadie
 * cargo; es la misma doctrina de `registration_enabled && mailer.isConfigured()`
 * en `GET /settings/public`: la precondicion se computa.
 *
 * Es pura y se exporta al lado del router para poder testearla sin levantar
 * Express ni la base, igual que `esUrlDeImagen` en `routes/settings.js`.
 */
function resolverDisponibilidad ({ topupMode, mpConfigured, creditPrice, supportEmail, puedeAbrirTicket }) {
  const precio = Number(creditPrice)

  const gatewayReason = topupMode === 'manual'
    ? 'disabled'
    : !mpConfigured
        ? 'not_configured'
        : !(precio > 0) ? 'no_price' : null

  const canales = []
  if (puedeAbrirTicket) canales.push('ticket')
  if (supportEmail) canales.push('email')

  // EL CAMINO MANUAL ES UN RESPALDO, NO UNA OPCION PARALELA.
  //
  // Se ofrece si y solo si la pasarela NO esta disponible, por el motivo que
  // sea: el operador la apago, falta el token, o el precio esta en cero. Con la
  // pasarela andando, ofrecer ademas "pedila por ticket" le da al usuario una
  // via mas lenta para lo mismo y a quien atiende, tickets que no hacian falta.
  //
  // Por eso se DERIVA de `gatewayReason` en vez de ser una tercera combinacion
  // que alguien tiene que acertar.
  const manualReason = !gatewayReason
    ? 'gateway_available'
    : canales.length === 0 ? 'no_channel' : null

  return {
    gateway: { available: !gatewayReason, reason: gatewayReason, provider: 'mercadopago' },
    // Con el manual apagado los canales se vacian: que existan da igual si no se
    // ofrecen, y devolverlos invitaria al frontend a dibujar botones muertos.
    manual: { available: !manualReason, reason: manualReason, channels: manualReason ? [] : canales }
  }
}

/** Que se puede comprar, a que precio, y si no se puede, como se pide la recarga. */
router.get('/methods', authorize('payments.create'), asyncHandler(async (req, res) => {
  const [s, app] = await Promise.all([
    billing.getSettings(),
    db('app_settings').where({ id: 1 }).select('support_email').first()
  ])
  const supportEmail = (app && app.support_email) || null

  const disp = resolverDisponibilidad({
    topupMode: s.topup_mode,
    mpConfigured: mercadoPago.isConfigured(),
    creditPrice: s.credit_price,
    supportEmail,
    // Los dos, porque son los dos que acepta `POST /support/tickets`
    // (`ESCRIBIR` en routes/support.js). Con solo el primero, a alguien de
    // soporte con `support.manage` se le esconderia el canal que si puede usar.
    puedeAbrirTicket: hasPermission(req.user, 'support.write.own') || hasPermission(req.user, 'support.manage')
  })

  return ok(res, {
    ...disp,
    manual: {
      ...disp.manual,
      instructions: s.manual_topup_instructions || null,
      support_email: disp.manual.channels.includes('email') ? supportEmail : null
    },
    // Se sigue devolviendo con la pasarela apagada A PROPOSITO: la tarjeta manual
    // lo necesita para poder decir "N creditos son $X" y que el ticket llegue con
    // un numero adentro en vez de "quiero cargar saldo".
    credit_price: Number(s.credit_price),
    payment_currency: s.payment_currency,
    currency: s.currency,
    currency_position: s.currency_position,
    min_credits: Number(s.min_topup_credits),
    max_credits: Number(s.max_topup_credits),
    // ALIAS DE TRANSICION. Lo lee el bundle viejo entre `systemctl restart` y el
    // rsync del frontend, que no son atomicos. Se saca en la version que viene.
    enabled: disp.gateway.available
  })
}))

router.post('/', authorize('payments.create'), validate(crearSchema), asyncHandler(async (req, res) => {
  const s = await billing.getSettings()

  // ANTES de `assertConfigured()`, y el orden importa: con la pasarela apagada a
  // proposito, "falta MP_ACCESS_TOKEN en el backend" no solo es un detalle de
  // infraestructura que no le corresponde al usuario, ademas es falso sobre la
  // causa. 403 y no 400 por el precedente de `POST /auth/register` con el
  // registro cerrado: el pedido esta bien formado, lo que pasa es que este panel
  // no ofrece eso.
  if (s.topup_mode === 'manual') throw ApiError.forbiddenKey('errors.payments.gatewayDisabled')

  mercadoPago.assertConfigured()

  // El precio del credito solo hace falta en el camino de creditos sueltos. Un
  // ciber que vende bloques de tiempo no tiene por que tener ese numero puesto,
  // y exigirlo aca haria fallar la compra por una configuracion que no
  // interviene.
  const precio = Number(s.credit_price)

  // --- El camino del ciber: un bloque de tiempo ------------------------------
  //
  // El importe y los minutos los pone el SERVIDOR leyendo la fila, nunca el
  // cliente: mandar el precio desde el navegador seria dejar que el comprador
  // elija cuanto paga. Es el mismo motivo por el que el importe de una recarga
  // se calcula aca y no se acepta del body.
  let bloque = null
  if (req.body.bloque_id) {
    bloque = await db('bloques_de_tiempo').where({ id: req.body.bloque_id, enabled: true }).first()
    if (!bloque) throw ApiError.badRequest('Ese bloque de tiempo no está disponible')
  }
  if (!bloque && !req.body.credits) {
    throw ApiError.badRequest('Indicá qué comprás: un bloque de tiempo o una cantidad de créditos')
  }

  const creditos = bloque ? 0 : Number(req.body.credits)
  if (!bloque) {
    if (!(precio > 0)) throw ApiError.badRequestKey('errors.payments.priceNotSet')
    const min = Number(s.min_topup_credits)
    const max = Number(s.max_topup_credits)
    if (min > 0 && creditos < min) throw ApiError.badRequestKey('errors.payments.belowMin', { min: String(min) })
    if (max > 0 && creditos > max) throw ApiError.badRequestKey('errors.payments.aboveMax', { max: String(max) })
  }

  const importe = bloque ? Number(bloque.precio) : Number((creditos * precio).toFixed(2))
  if (!(importe > 0)) throw ApiError.badRequestKey('errors.payments.amountTooSmall')

  const [id] = await db('payments').insert({
    user_id: req.user.id,
    provider: 'mercadopago',
    status: 'pending',
    credits: creditos,
    amount: importe,
    currency: s.payment_currency,
    bloque_id: bloque ? bloque.id : null,
    // Congelados los dos: si el bloque cambia de precio o de duracion mientras
    // el checkout esta abierto, el cliente recibe lo que le prometio la pantalla.
    minutos: bloque ? bloque.minutos : null,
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
      panelName: (app && app.panel_name) || 'LuchoVMs',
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

/**
 * Volver al checkout que quedo a medias.
 *
 * El caso real: el usuario esta en Mercado Pago, toca "atras" del navegador por
 * error, y la fila queda `pending`. Hasta ahora eso era un callejon sin salida
 * -- el panel no devolvia ni el `preference_id`, asi que no habia con que
 * reconstruir la URL-- y lo unico que le quedaba era escribir el monto otra vez,
 * generando una preferencia nueva y dejando la anterior tirada.
 *
 * Se le PREGUNTA a Mercado Pago en vez de guardarnos el `init_point` al crear:
 * la pasarela es la unica que sabe si el checkout sigue vivo. Desde que la
 * preferencia lleva `expires`, a las 24 h deja de aceptar pagos, y una URL
 * guardada seguiria ahi apuntando a algo muerto. Ademas asi funciona con las
 * filas que ya existen, que una columna nueva dejaria sin arreglo.
 *
 * No cambia ningun estado: es una consulta que devuelve a donde ir.
 *
 * NO SE BLOQUEA CON `topup_mode = 'manual'`, aunque a primera vista parezca que
 * si. Este endpoint no CREA una preferencia: lee una que ya existe. El
 * compromiso economico se tomo cuando se creo, y Mercado Pago le manda ese mismo
 * checkout al usuario por su app y por correo. Bloquearlo no impide el pago:
 * solo le saca NUESTRA forma de volver, y deja la fila `pending` sin salida
 * desde el panel.
 */
router.post('/:id/reintentar', authorize('payments.create'), asyncHandler(async (req, res) => {
  const fila = await db('payments').where({ id: Number(req.params.id) }).first()
  if (!fila) throw ApiError.notFoundKey('errors.payments.notFound', { id: req.params.id })
  // Mismo criterio que `GET /payments/:id`: el propio, o el permiso de ver todos.
  if (fila.user_id !== req.user.id && !hasPermission(req.user, 'payments.read.all')) {
    throw ApiError.forbiddenKey('errors.auth.forbidden')
  }
  if (fila.status !== 'pending') throw ApiError.conflictKey('errors.payments.notRetryable')
  if (!fila.preference_id) throw ApiError.conflictKey('errors.payments.noCheckout')

  mercadoPago.assertConfigured()

  const pref = await mercadoPago.consultarPreferencia(fila.preference_id)
    .catch(() => null)
  if (!pref || !pref.init_point) throw ApiError.conflictKey('errors.payments.checkoutGone')

  // `expires` + `expiration_date_to` los pone `crearPreferencia`. Se comprueba
  // aca y no se confia en la edad de la fila: el que manda es el vencimiento que
  // tiene la pasarela, que es quien va a rechazar el pago.
  const vencida = pref.expires && pref.expiration_date_to &&
    new Date(pref.expiration_date_to).getTime() <= Date.now()
  if (vencida) throw ApiError.conflictKey('errors.payments.checkoutExpired')

  return ok(res, { init_point: pref.init_point })
}))

// El router es la exportacion principal, asi `app.js` sigue montando este modulo
// tal cual. `barrerPendientes` viaja como propiedad para que `server.js` pueda
// programarlo sin que la conciliacion se mude de archivo: vive acá, al lado de
// los tres candados del webhook, que es lo que hay que leer para entenderla.
module.exports = router
module.exports.barrerPendientes = barrerPendientes
// Pura y sin dependencias: se exporta para `test/payments.test.js`, que asi
// puede fijar la precedencia de los motivos sin base ni Express.
module.exports.resolverDisponibilidad = resolverDisponibilidad
