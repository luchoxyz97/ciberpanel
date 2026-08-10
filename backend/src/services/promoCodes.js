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
 * El `UNIQUE(promo_code_id, user_id, use_index)` cierra el otro flanco, que es
 * distinto: el UPDATE acota el TOTAL de canjes y el UNIQUE acota los canjes POR
 * CUENTA. Hacen falta los dos.
 *
 * Ese indice llevaba dos columnas y por eso el limite por cuenta era UNO y no se
 * podia configurar. `use_index` -- el ordinal del canje para esa cuenta-- es lo
 * que lo vuelve un tope de verdad (`promo_codes.max_uses_per_user`) sin perder la
 * garantia: dos canjes simultaneos de la misma cuenta cuentan los mismos canjes
 * previos, calculan el mismo ordinal y uno choca. La comprobacion en JS sigue
 * siendo, como antes, para el mensaje y no para el limite.
 *
 * `max_uses_per_user` es NULL para "sin limite", igual que `max_uses`. La API
 * acepta 0 y lo normaliza a NULL antes de guardar: en la base hay una sola forma
 * de decirlo, asi que ninguna consulta tiene que acordarse de dos.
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
 * Cuantas veces canjeo ya esta cuenta este codigo.
 *
 * Sirve para dos cosas a la vez: comparar contra `max_uses_per_user` y calcular
 * el `use_index` del canje que viene. La consulta va por el propio
 * `UNIQUE(promo_code_id, user_id, use_index)`, cuyas dos primeras columnas son
 * exactamente las del `where`.
 */
async function contarCanjesDeLaCuenta (userId, promoCodeId, trx) {
  const fila = await trx('promo_redemptions')
    .where({ promo_code_id: promoCodeId, user_id: userId })
    .count({ n: '*' })
    .first()
  return Number((fila && fila.n) || 0)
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

  const codigo = await trx('promo_codes').where({ id: promoCodeId }).first()
  if (!codigo) return null

  // El tope POR CUENTA se mira ANTES del UPDATE condicional, y el orden importa:
  // al reves se consumiria un uso del tope global para despues rechazar el canje,
  // y ese uso no vuelve. Las dos rutas que llaman aca son transaccionales, asi
  // que un rollback lo taparia -- pero depender del rollback para no descontar de
  // mas es justo el tipo de cosa que deja de ser cierta el dia que alguien
  // agregue una tercera ruta.
  //
  // Se cuenta SIEMPRE, incluso con el tope en ilimitado: el numero no se usa
  // solo para comparar contra el tope, tambien es el `use_index` de la fila que
  // se va a insertar. Saltear la cuenta cuando no hay tope dejaria todos los
  // canjes de esa cuenta en `use_index = 1`, y el UNIQUE de tres columnas
  // rechazaria el segundo -- o sea que "ilimitado" seria el unico caso roto.
  const usados = await contarCanjesDeLaCuenta(userId, promoCodeId, trx)
  if (codigo.max_uses_per_user != null && usados >= codigo.max_uses_per_user) return null

  // El UPDATE condicional descrito arriba: comprobar y consumir en un solo paso.
  const afectadas = await trx('promo_codes')
    .where({ id: promoCodeId, enabled: true })
    .where((q) => q.whereNull('max_uses').orWhereRaw('uses_count < max_uses'))
    .where((q) => q.whereNull('expires_at').orWhereRaw('expires_at > UTC_TIMESTAMP()'))
    .increment('uses_count', 1)

  if (!afectadas) return null

  const credits = Number(codigo.credits)

  await trx('promo_redemptions').insert({
    promo_code_id: codigo.id,
    // Copia del texto: el codigo se puede borrar y el historial tiene que
    // seguir diciendo de que campaña salio esta recarga.
    code_text: codigo.code,
    user_id: userId,
    credits,
    // El ordinal que sostiene el `UNIQUE(promo_code_id, user_id, use_index)`. Es
    // lo que sigue cerrando la carrera entre dos canjes simultaneos de la misma
    // cuenta ahora que el tope no es siempre 1: los dos calculan el mismo numero
    // y uno choca.
    use_index: usados + 1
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
 * Los dos topes los siguen haciendo cumplir la base --el UPDATE condicional el
 * global, el UNIQUE de tres columnas el de por cuenta--: lo que hay aca es solo
 * la pregunta previa que elige el mensaje, y su respuesta puede quedar vieja
 * entre la consulta y el insert. Por eso el `catch` de `ER_DUP_ENTRY` sigue
 * estando y traduce a lo mismo.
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
    if (fila.max_uses_per_user != null) {
      const usados = await contarCanjesDeLaCuenta(userId, fila.id, trx)
      if (usados >= fila.max_uses_per_user) {
        // Dos mensajes y no uno: con el tope en 1, "ya canjeaste ese codigo" es
        // exacto y es lo que decia siempre. Con el tope en 3 seria falso -- si
        // canjeo, y todavia podia--, asi que ahi el mensaje habla del limite.
        throw ApiError.conflictKey(
          fila.max_uses_per_user === 1 ? 'errors.promo.alreadyUsed' : 'errors.promo.limitReached'
        )
      }
    }

    let resultado
    try {
      resultado = await canjear(userId, fila.id, trx)
    } catch (err) {
      // La carrera que el `if` de arriba no puede cerrar.
      if (err && err.code === 'ER_DUP_ENTRY') {
        throw ApiError.conflictKey(
          fila.max_uses_per_user === 1 ? 'errors.promo.alreadyUsed' : 'errors.promo.limitReached'
        )
      }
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
