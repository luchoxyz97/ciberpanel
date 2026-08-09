'use strict'

const crypto = require('node:crypto')
const db = require('../db/knex')
const billing = require('./billing')
const { ApiError } = require('../utils/errors')

/**
 * Codigos promocionales: saldo de regalo para cuentas nuevas.
 *
 * ------------------------------------------------------------------------
 * EL TOPE LO HACE CUMPLIR LA BASE, NO UN `if`
 * ------------------------------------------------------------------------
 *
 * Un codigo con `max_uses = 100` publicado en redes recibe canjes simultaneos
 * por definicion. Con la forma obvia -- leer `uses_count`, compararlo, insertar--
 * dos canjes que llegan juntos leen el mismo 99, los dos pasan la comparacion y
 * los dos entran: se entregan mas canjes que el tope y nadie se entera hasta
 * mirar el saldo regalado.
 *
 * Por eso el consumo es UN SOLO `UPDATE` condicional que incrementa el contador
 * y que la base evalua atomicamente. Si afecta 0 filas, no hay canje -- se
 * agoto, vencio o lo borraron-- y no hay ninguna ventana entre la comprobacion y
 * el efecto.
 *
 * El `UNIQUE(promo_code_id, user_id)` cierra el otro flanco, que es distinto: el
 * UPDATE acota el TOTAL de canjes y el UNIQUE acota los canjes POR CUENTA.
 * Hacen falta los dos.
 *
 * ------------------------------------------------------------------------
 * SE VALIDA AL REGISTRARSE, SE ACREDITA AL VERIFICAR
 * ------------------------------------------------------------------------
 *
 * Validar en el alta es para que quien escribe mal el codigo se entere ahi
 * mismo. Acreditar recien al verificar el correo es lo que impide que un script
 * queme una campaña entera con mil cuentas que nunca verifica.
 *
 * Entre los dos momentos el codigo puede agotarse, vencer o desaparecer, asi que
 * `canjear` REVALIDA. Si ya no sirve, la cuenta se activa igual y no se acredita
 * nada: verificar el correo es un acto del usuario y no puede quedar rehen de
 * una campaña que se termino mientras el abria el mail.
 */

/**
 * Alfabeto sin `O`, `0`, `I`, `1`: son codigos que la gente copia a mano desde
 * una imagen o los dicta por telefono, y esos cuatro caracteres son la fuente
 * clasica de "me dice que no existe" sobre un codigo que si existe.
 */
const ALFABETO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function sugerirCodigo (largo = 10) {
  const bytes = crypto.randomBytes(largo)
  let out = ''
  for (let i = 0; i < largo; i++) out += ALFABETO[bytes[i] % ALFABETO.length]
  return out
}

/**
 * Los codigos se guardan y se comparan en MAYUSCULAS y sin espacios.
 *
 * La collation de la tabla (`utf8mb4_unicode_ci`) ya es insensible a
 * mayusculas, asi que el UNIQUE atrapa igual `verano25` y `VERANO25`; normalizar
 * es para que el listado se vea prolijo y para no depender de una propiedad de
 * la collation, que en esta base no es uniforme -- conviven tres.
 */
function normalizar (code) {
  return String(code || '').trim().toUpperCase().replace(/\s+/g, '')
}

/**
 * Busca un codigo canjeable. Devuelve la fila o `null`.
 *
 * Las tres condiciones de validez se comprueban EN LA CONSULTA, incluida la
 * fecha. Pero contra `UTC_TIMESTAMP()` y **no** contra `NOW()`.
 *
 * A diferencia de `refresh_tokens`, aca el vencimiento no es un TTL que calcula
 * el servidor: es una fecha absoluta que elige un administrador y que entra por
 * el body como ISO. Se escribe desde Node y se lee desde Node, asi que la
 * columna contiene UTC de punta a punta --el driver convierte en las dos
 * direcciones-- y es coherente consigo misma.
 *
 * Lo que no era coherente era compararla contra `NOW()`, que devuelve la hora
 * local del host (UTC-3): un codigo seguia canjeable tres horas despues de la
 * hora que puso el administrador. `UTC_TIMESTAMP()` pone las dos puntas en la
 * misma escala.
 */
async function buscarCanjeable (code, trx = db) {
  const normalizado = normalizar(code)
  if (!normalizado) return null

  return trx('promo_codes')
    .where({ code: normalizado, enabled: true })
    .where((q) => q.whereNull('max_uses').orWhereRaw('uses_count < max_uses'))
    .where((q) => q.whereNull('expires_at').orWhereRaw('expires_at > UTC_TIMESTAMP()'))
    .first()
}

/**
 * Consume un canje y acredita el saldo. Devuelve `{ credits, code }` o `null`.
 *
 * Va SIEMPRE dentro de la transaccion de quien llama -- en el registro, la misma
 * que consume el token de verificacion y activa la cuenta-- para que no exista
 * el estado intermedio "cuenta activada sin el saldo que se le prometio".
 */
async function canjear (userId, promoCodeId, trx) {
  if (!promoCodeId) return null

  // El UPDATE condicional descrito arriba: comprobar y consumir en un solo paso.
  const afectadas = await trx('promo_codes')
    .where({ id: promoCodeId, enabled: true })
    .where((q) => q.whereNull('max_uses').orWhereRaw('uses_count < max_uses'))
    .where((q) => q.whereNull('expires_at').orWhereRaw('expires_at > UTC_TIMESTAMP()'))
    .increment('uses_count', 1)

  if (!afectadas) return null

  const codigo = await trx('promo_codes').where({ id: promoCodeId }).first()
  const credits = Number(codigo.credits)

  await trx('promo_redemptions').insert({
    promo_code_id: codigo.id,
    // Copia del texto: el codigo se puede borrar y el historial tiene que
    // seguir diciendo de que campaña salio esta recarga.
    code_text: codigo.code,
    user_id: userId,
    credits
  })

  if (credits !== 0) {
    // Por `billing.record`, que es el unico camino que escribe `users.credits`:
    // si el saldo se moviera por afuera, la suma del libro mayor dejaria de
    // cuadrar con la columna y no habria forma de saber cual de las dos miente.
    await billing.record(userId, {
      amount: credits,
      kind: 'topup',
      description: `Código promocional ${codigo.code}`
    }, trx)
  }

  return { credits, code: codigo.code }
}

/**
 * Valida un codigo en el alta y devuelve su id, o lanza un 400 con el motivo.
 *
 * Se llama ANTES de mirar si el correo ya existe, para que el rechazo por codigo
 * no dependa de la existencia de la cuenta: si se hiciera despues, la diferencia
 * entre "codigo invalido" y el 200 generico del anti-enumeracion convertiria el
 * registro en un detector de cuentas.
 */
async function resolverParaRegistro (code, trx = db) {
  if (!code) return null
  const fila = await buscarCanjeable(code, trx)
  if (!fila) {
    throw ApiError.badRequestKey('errors.auth.promoInvalid', null, [
      { field: 'promo_code', message: 'El código promocional no existe, ya venció o se agotó' }
    ])
  }
  return fila.id
}

/**
 * Canje desde la cuenta, sin compra ni registro de por medio.
 *
 * Es el mismo mecanismo de arriba con dos diferencias, y las dos son
 * deliberadas:
 *
 *  - **Se acredita en el acto.** El diferimiento del registro existe para que un
 *    script no queme una campaña con mil cuentas que nunca verifica; aca la
 *    cuenta ya esta verificada y hay sesion, asi que no hay nada que diferir.
 *  - **El error dice que paso.** En el alta el mensaje es generico para no
 *    convertir el formulario en un detector de cuentas. Aca el usuario ya esta
 *    adentro: decirle "ya lo usaste" en vez de "no sirve" es la diferencia entre
 *    entender y escribir un ticket.
 *
 * El tope lo siguen haciendo cumplir la base y el `UNIQUE(promo_code_id,
 * user_id)`, igual que siempre: esta funcion no agrega ni una comprobacion
 * propia, solo compone las dos que ya existen dentro de una transaccion.
 */
async function canjearAhora (userId, code) {
  const normalizado = normalizar(code)
  if (!normalizado) throw ApiError.badRequestKey('errors.promo.invalid')

  return db.transaction(async (trx) => {
    const fila = await buscarCanjeable(normalizado, trx)
    if (!fila) throw ApiError.badRequestKey('errors.promo.invalid')

    // El UNIQUE es quien decide de verdad -- entre esta consulta y el insert
    // puede entrar otro pedido del mismo usuario--, pero preguntar antes da el
    // mensaje correcto en el caso normal en vez de un choque de indice.
    const ya = await trx('promo_redemptions').where({ promo_code_id: fila.id, user_id: userId }).first()
    if (ya) throw ApiError.conflictKey('errors.promo.alreadyUsed')

    let resultado
    try {
      resultado = await canjear(userId, fila.id, trx)
    } catch (err) {
      // La carrera que el `if` de arriba no puede cerrar.
      if (err && err.code === 'ER_DUP_ENTRY') throw ApiError.conflictKey('errors.promo.alreadyUsed')
      throw err
    }

    // `canjear` devuelve null cuando el UPDATE condicional no afecto filas: el
    // codigo se agoto o vencio entre la busqueda y el consumo.
    if (!resultado) throw ApiError.badRequestKey('errors.promo.invalid')
    return resultado
  })
}

module.exports = {
  ALFABETO,
  canjearAhora,
  sugerirCodigo,
  normalizar,
  buscarCanjeable,
  canjear,
  resolverParaRegistro
}
