'use strict'

const crypto = require('node:crypto')
const config = require('../config')
const { ApiError } = require('../utils/errors')

/**
 * Checkout Pro de Mercado Pago, contra su API REST.
 *
 * ------------------------------------------------------------------------
 * SIN SDK, A PROPOSITO
 * ------------------------------------------------------------------------
 *
 * La integracion son DOS llamadas HTTP -- crear la preferencia y consultar el
 * pago-- y Node 22 trae `fetch` global. El paquete oficial agregaria una
 * dependencia en produccion, con su cadena de transitivas y su ciclo de
 * actualizaciones, a cambio de ahorrar treinta lineas. La firma del webhook hay
 * que escribirla igual.
 *
 * ------------------------------------------------------------------------
 * LOS TRES CANDADOS DEL WEBHOOK
 * ------------------------------------------------------------------------
 *
 * Un webhook es un endpoint PUBLICO que mueve dinero, asi que no alcanza con
 * uno. Cada candado tapa un agujero distinto y ninguno se manifiesta como un
 * error visible cuando falta:
 *
 *  1. **La firma** (`validarFirma`, aca). Sin ella cualquiera acredita saldo
 *     mandando un POST.
 *  2. **No creerle al aviso** (`consultarPago`, aca). El cuerpo del webhook
 *     solo dice A QUE pago mirar; el estado se pide contra la API con nuestro
 *     token. Confiar en un `status: approved` del cuerpo es confiar en algo que
 *     escribio el que llamo.
 *  3. **El `UPDATE` condicional** (en `routes/payments.js`). Mercado Pago
 *     REINTENTA el mismo aviso -- es su comportamiento normal--, y sin eso el
 *     saldo entra dos veces.
 *
 * ------------------------------------------------------------------------
 * LA FIRMA, EN DETALLE
 * ------------------------------------------------------------------------
 *
 * Llega en dos encabezados:
 *
 *   x-signature: ts=1704908010,v1=618c85345248dd820d5fd456117c2ab2ef8eda45...
 *   x-request-id: bb56a2f0-3ccf-4a37-a6ba-cb0d0e4e01d2
 *
 * y el manifiesto que se firma es, literal:
 *
 *   id:<data.id>;request-id:<x-request-id>;ts:<ts>;
 *
 * Tres detalles que arruinan la validacion si se pasan por alto: el `data.id`
 * sale del QUERY STRING (`?data.id=...`) y va en minusculas; los campos que
 * falten se omiten enteros pero el orden nunca cambia; y el punto y coma final
 * forma parte del manifiesto.
 *
 * Que el `data.id` venga de la query y no del cuerpo tiene una consecuencia
 * buena: no hace falta el body crudo, asi que `express.json()` puede seguir
 * parseando normalmente -- al reves de Stripe, donde hay que reservar el raw
 * body antes del middleware.
 */

const API = 'https://api.mercadopago.com'

function isConfigured () {
  return Boolean(config.payments.mercadoPago.accessToken)
}

function assertConfigured () {
  if (isConfigured()) return true
  throw ApiError.badRequestKey('errors.payments.notConfigured', { faltan: 'MP_ACCESS_TOKEN' })
}

/** Para la pantalla de ajustes. El token nunca sale. */
function describe () {
  const mp = config.payments.mercadoPago
  return {
    provider: 'mercadopago',
    configured: isConfigured(),
    // Sin secreto el webhook no puede validar nada y los pagos se quedarian en
    // `pending` para siempre. Se informa aparte porque es el descuido tipico:
    // se copia el token, se olvida el secreto, y el sintoma aparece recien
    // cuando alguien paga.
    webhook_secret_set: Boolean(mp.webhookSecret),
    access_token_hint: mp.accessToken ? `${mp.accessToken.slice(0, 8)}…` : null
  }
}

async function pedir (ruta, { method = 'GET', body, idempotencyKey } = {}) {
  assertConfigured()
  const mp = config.payments.mercadoPago

  const headers = {
    Authorization: `Bearer ${mp.accessToken}`,
    'Content-Type': 'application/json'
  }
  // Mercado Pago usa esta clave para no crear dos preferencias si el pedido se
  // reintenta por un corte de red del lado nuestro.
  if (idempotencyKey) headers['X-Idempotency-Key'] = idempotencyKey

  const res = await fetch(`${API}${ruta}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(mp.timeoutMs)
  })

  const texto = await res.text()
  let data = null
  try { data = texto ? JSON.parse(texto) : null } catch { /* respuesta no-JSON */ }

  if (!res.ok) {
    // El detalle va al log y no al usuario: puede traer datos de la cuenta.
    console.error(`[mercadopago] ${method} ${ruta} -> ${res.status}`, texto.slice(0, 500))
    throw ApiError.badRequestKey('errors.payments.gatewayFailed')
  }
  return data
}

/**
 * Crea la preferencia y devuelve a donde mandar al usuario.
 *
 * `back_urls` se arma con `PANEL_PUBLIC_URL` y NUNCA con `req.get('host')`. Es
 * la misma trampa de host header que ya evita el reset de contraseña: un
 * encabezado que manda el cliente no puede decidir a donde vuelve el cliente
 * despues de pagar.
 *
 * `external_reference` es el id de nuestra fila. Es el hilo que permite atar el
 * aviso a un pago aunque se pierda todo lo demas.
 */
/**
 * Un instante futuro con el formato que pide Mercado Pago: ISO 8601 CON offset
 * explicito (`2026-08-09T21:45:39.000-03:00`). Un ISO en Z lo rechaza.
 *
 * El offset sale del reloj del host via `getTimezoneOffset`, que devuelve los
 * minutos AL REVES del signo habitual -- UTC-3 da +180-- y por eso se invierte.
 */
function expiraEn (horas) {
  const t = new Date(Date.now() + horas * 3_600_000)
  const offMin = -t.getTimezoneOffset()
  const signo = offMin >= 0 ? '+' : '-'
  const abs = Math.abs(offMin)
  const hh = String(Math.floor(abs / 60)).padStart(2, '0')
  const mm = String(abs % 60).padStart(2, '0')
  const local = new Date(t.getTime() + offMin * 60_000).toISOString().slice(0, 23)
  return `${local}${signo}${hh}:${mm}`
}

async function crearPreferencia ({ payment, user, panelName, notificationUrl }) {
  const base = config.mail.panelPublicUrl
  if (!base) throw ApiError.badRequestKey('errors.payments.notConfigured', { faltan: 'PANEL_PUBLIC_URL' })

  const pref = await pedir('/checkout/preferences', {
    method: 'POST',
    idempotencyKey: `vpscp-payment-${payment.id}`,
    body: {
      items: [{
        id: `creditos-${payment.id}`,
        // `Number()` y no la columna cruda: `payment.credits` es un DECIMAL(12,6)
        // y el driver lo entrega como "80.000000", asi que el titulo que ve el
        // cliente en la pasarela decia "80.000000 créditos". Los ceros de la
        // escala interna no tienen por que salir del panel.
        title: `${panelName} — ${Number(payment.credits)} créditos`,
        quantity: 1,
        currency_id: payment.currency,
        unit_price: Number(payment.amount)
      }],
      payer: { email: user.email },
      external_reference: String(payment.id),
      notification_url: notificationUrl,
      // La preferencia CADUCA, y sin esto no caducaba nunca.
      //
      // No es cosmetico: es lo que habilita al barrido de pendientes a marcar
      // `expired` sin riesgo. Sin caducidad, Mercado Pago sigue aceptando el
      // pago semanas despues, y una fila marcada `expired` de nuestro lado ya no
      // entra en el UPDATE condicional que acredita -- o sea, plata cobrada y
      // creditos no entregados. Con caducidad, cuando el barrido llega la
      // pasarela ya rechaza el pago y los dos lados dicen lo mismo.
      //
      // `expires` VA SI O SI, y es el error que se comio la primera version:
      // `expiration_date_to` sola se guarda pero NO se aplica. Consultando la
      // preferencia recien creada se veia la fecha puesta y `expires: false` al
      // lado, o sea una caducidad decorativa -- y con ella, un barrido que
      // vencia filas que Mercado Pago habria seguido cobrando.
      expires: true,
      expiration_date_to: expiraEn(config.payments.pendingTtlHours),
      back_urls: {
        success: `${base}/creditos/resultado?pago=${payment.id}`,
        pending: `${base}/creditos/resultado?pago=${payment.id}`,
        failure: `${base}/creditos/resultado?pago=${payment.id}`
      },
      auto_return: 'approved',
      statement_descriptor: panelName.slice(0, 22)
    }
  })

  return { id: pref.id, init_point: pref.init_point, sandbox_init_point: pref.sandbox_init_point }
}

/** El estado REAL del pago. Es lo unico que se cree; ver el candado 2. */
async function consultarPago (id) {
  return pedir(`/v1/payments/${encodeURIComponent(id)}`)
}

/**
 * La preferencia, para saber si el checkout TODAVIA se puede pagar.
 *
 * Es una pregunta distinta de `consultarPago`: aquella mira un pago que ya
 * existe; esta mira el checkout, que puede no haberse usado nunca. La usa el
 * reintento, y lo que le importa es `init_point` -- la URL a la que volver-- y
 * si la preferencia caduco.
 *
 * Se le pregunta a Mercado Pago en vez de guardarnos la URL porque la pasarela
 * es la unica que sabe si sigue viva: desde que la preferencia lleva `expires`,
 * a las 24 h deja de aceptar pagos, y una URL guardada seguiria apuntando ahi
 * como si nada.
 */
async function consultarPreferencia (id) {
  return pedir(`/checkout/preferences/${encodeURIComponent(id)}`)
}

/**
 * Busca los pagos de UNA intencion nuestra por su `external_reference`.
 *
 * Existe para el caso que `consultarPago` no cubre: el aviso nunca llego, asi
 * que no tenemos el id de Mercado Pago y no hay nada que consultar. Sin esto,
 * un webhook perdido deja el pago en `pending` para siempre -- la plata salio de
 * la cuenta del cliente y el saldo no entro-- y la unica salida es un ticket.
 *
 * Devuelve el ULTIMO, que es el que vale: un mismo checkout puede generar
 * varios intentos (una tarjeta rechazada y despues otra que pasa).
 */
async function buscarPorReferencia (referencia) {
  const r = await pedir(`/v1/payments/search?external_reference=${encodeURIComponent(referencia)}&sort=date_created&criteria=desc`)
  const resultados = (r && r.results) || []
  // El aprobado gana sobre el ultimo: si hubo un rechazo despues de un pago
  // bueno -- reintento del usuario sobre algo que ya habia entrado-- lo que
  // importa es que hay plata.
  return resultados.find((p) => p.status === 'approved') || resultados[0] || null
}

/**
 * ¿El aviso viene de Mercado Pago? Ver "LA FIRMA, EN DETALLE".
 *
 * Sin `MP_WEBHOOK_SECRET` devuelve `false` y no `true`: un webhook sin secreto
 * es un endpoint publico que acredita saldo, y fallar abierto ahi seria peor
 * que no tener la funcionalidad. El sintoma -- los pagos se quedan en
 * `pending`-- es visible y se arregla poniendo la variable; el contrario no se
 * ve hasta que alguien se regala mil creditos.
 */
function validarFirma ({ signature, requestId, dataId }) {
  const secreto = config.payments.mercadoPago.webhookSecret
  if (!secreto) {
    console.error('[mercadopago] llego un webhook y falta MP_WEBHOOK_SECRET: se rechaza')
    return false
  }
  if (!signature || !dataId) return false

  const partes = Object.fromEntries(
    String(signature).split(',').map((p) => {
      const i = p.indexOf('=')
      return i === -1 ? [p.trim(), ''] : [p.slice(0, i).trim(), p.slice(i + 1).trim()]
    })
  )
  const ts = partes.ts
  const v1 = partes.v1
  if (!ts || !v1) return false

  // El `data.id` va en minusculas y el punto y coma final es parte del
  // manifiesto. Los campos ausentes se omiten enteros, el orden no cambia.
  let manifiesto = `id:${String(dataId).toLowerCase()};`
  if (requestId) manifiesto += `request-id:${requestId};`
  manifiesto += `ts:${ts};`

  const esperado = crypto.createHmac('sha256', secreto).update(manifiesto).digest('hex')

  // `timingSafeEqual` exige la misma longitud, asi que se compara antes: un
  // `v1` de otro largo no es un candidato, es basura.
  const a = Buffer.from(esperado, 'utf8')
  const b = Buffer.from(v1, 'utf8')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/**
 * El estado de Mercado Pago traducido al nuestro.
 *
 * `in_process` y `pending` son lo mismo para el panel: la plata todavia no
 * esta. Es el caso normal de un pago por transferencia o en efectivo, que puede
 * tardar dias -- y por eso el usuario NO tiene que quedarse mirando la pantalla.
 */
function mapearEstado (status) {
  switch (status) {
    case 'approved': return 'approved'
    case 'authorized': return 'pending'
    case 'in_process': return 'pending'
    case 'pending': return 'pending'
    case 'rejected': return 'rejected'
    case 'cancelled': return 'cancelled'
    case 'refunded': return 'refunded'
    case 'charged_back': return 'refunded'
    default: return 'pending'
  }
}

module.exports = {
  isConfigured,
  assertConfigured,
  describe,
  crearPreferencia,
  consultarPago,
  consultarPreferencia,
  buscarPorReferencia,
  validarFirma,
  mapearEstado
}
