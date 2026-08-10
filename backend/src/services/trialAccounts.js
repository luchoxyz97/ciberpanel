'use strict'

const db = require('../db/knex')
const { ApiError } = require('../utils/errors')

/**
 * Cuentas trial: quien todavia no pago no toma una IP publica dedicada.
 *
 * La regla, entera: toda cuenta nace trial (`users.is_trial`, DEFAULT true) y
 * deja de serlo cuando un pago llega a `approved` o cuando un administrador lo
 * decide. Mientras sea trial, lo unico que no puede pedir es una IP publica
 * DEDICADA. Todo el resto del panel le funciona igual.
 *
 * El motivo esta en la migracion `20260810000003_cuentas_trial` y vale
 * repetirlo corto porque es contraintuitivo: el saldo NO acota el consumo de IPs.
 * Suspender una VM no libera su direccion -- `suspendForDebt` solo marca
 * `admin_suspended`-- asi que una cuenta que se quedo sin creditos deja de gastar
 * pero sigue reteniendo la IP para siempre. Sin este estado, unas pocas altas que
 * nadie va a pagar vacian un pool de 17 direcciones de forma permanente.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO LO DEJA INCOMUNICADO
 * ------------------------------------------------------------------------
 *
 * Porque una VM sin IP publica NO es una VM sin acceso, y esa confusion es lo
 * unico que haria de esta regla algo hostil. Sin publica no se publica ningun
 * puerto a internet --`networkEngine.resolvePortMode` lo rechaza de frente-- pero
 * la maquina sigue siendo alcanzable EN TODOS SUS PUERTOS desde los origenes de
 * confianza de su dueño: sus otras VMs y los peers de las redes VPN que la
 * autorizan (ver el set `origenes_vm<N>` en `nftGenerator`). Y la consola del
 * panel entra aunque la VM no tenga red.
 *
 * O sea que un trial con una VM y una red VPN tiene la experiencia completa. Lo
 * unico que le falta es exponer un servicio a internet, que es justamente lo que
 * cuesta una direccion IPv4.
 *
 * ------------------------------------------------------------------------
 * UN SOLO LUGAR
 * ------------------------------------------------------------------------
 *
 * Mismo criterio que `vpnEligibility`: el predicado y el `assert` viven juntos
 * para que no puedan divergir dos versiones de la misma regla. `salirDeTrial`
 * esta aca por un motivo mas fuerte todavia -- es la contracara de un flag
 * booleano, que es un estado que hay que acordarse de apagar--: cuando mañana
 * haya una segunda pasarela, hay UNA funcion que buscar y no un `update` suelto
 * escondido en medio de un webhook.
 */

async function esTrial (userId, trx = db) {
  const fila = await trx('users').where({ id: userId }).select('is_trial').first()
  if (!fila) throw ApiError.notFound(`No existe el usuario ${userId}`)
  return Boolean(fila.is_trial)
}

/**
 * Puerta de las dos operaciones que le dan una IP publica a una VM: el alta y el
 * resize que la agrega.
 *
 * El mensaje --que vive en i18n-- da las dos salidas en vez de negar y punto:
 * comprar creditos habilita la opcion sola, y si de verdad hace falta antes, un
 * ticket de soporte. Sin eso el usuario no tiene forma de saber que el bloqueo
 * tiene una puerta, ni cual.
 */
async function assertPuedeTomarIpPublica (userId, trx = db) {
  if (!(await esTrial(userId, trx))) return true
  throw ApiError.badRequestKey('errors.vm.trialNoPublicIp')
}

/**
 * Saca a una cuenta del trial. Idempotente a proposito: la llama el webhook de
 * la pasarela, que reintenta por diseño.
 *
 * Recibe `trx` porque quien la llama la corre DENTRO de la transaccion que
 * acredita el pago: si quedara afuera existiria el instante "el pago entro pero
 * la cuenta sigue siendo trial", que es el mismo tipo de estado intermedio que
 * `promoCodes.canjear` evita metiendose en la transaccion del registro.
 */
async function salirDeTrial (userId, trx = db) {
  await trx('users').where({ id: userId, is_trial: true }).update({ is_trial: false, updated_at: trx.fn.now() })
}

/**
 * El trial describe a un CLIENTE que todavia no pago, asi que solo tiene sentido
 * sobre una cuenta de rol `user`. Un administrador de prueba no es un caso raro:
 * es una contradiccion, y una que se cobra cara.
 *
 * `GET /network/options` calcula el motivo para QUIEN PREGUNTA y no para el dueño
 * de la VM que se esta dando de alta. Un administrador marcado trial ve el check
 * de IP publica deshabilitado en TODAS las altas que haga -- incluidas las de
 * clientes que si pagaron-- con un cartel que le dice que compre creditos por
 * Mercado Pago. El alta no llega a fallar, porque quien decide es `createVm`
 * mirando al dueño, pero el formulario ya no le deja marcar la opcion: se
 * autoinhabilita una funcion y el mensaje que recibe habla de otra cosa.
 */
function aplicaAlRol (roleSlug) {
  return roleSlug === 'user'
}

/**
 * Que valor de `is_trial` corresponde a un PATCH de usuario. `undefined` significa
 * "no escribas la columna".
 *
 * `roleSlug` es el rol RESULTANTE y no el que la cuenta tenia: un mismo PATCH puede
 * cambiar el rol y el interruptor a la vez, y lo que importa es como queda al final.
 *
 * Las dos mitades de la regla no son la misma cosa:
 *
 *   - El `false` forzado es el que sostiene el invariante. Sin el, promover a
 *     administrador a alguien que estaba en trial lo dejaria siendo un
 *     administrador trial: la misma incoherencia entrando por la otra puerta, y
 *     sin que nadie haya pedido nada raro.
 *
 *   - El rechazo es solo para la contradiccion EXPLICITA, y mira el VALOR y no la
 *     presencia del campo. El dialogo del panel manda `is_trial` en todos los
 *     guardados, este tocado o no; fallar porque el campo viene romperia cualquier
 *     edicion de un administrador --cambiarle el nombre-- sin que nadie haya
 *     tocado el interruptor.
 */
function resolverIsTrial ({ roleSlug, pedido }) {
  if (aplicaAlRol(roleSlug)) return pedido
  if (pedido === true) {
    throw ApiError.badRequest('Una cuenta con rol de administrador no puede ser de prueba: el trial significa "todavia no pago" y lo unico que hace es limitar pedir una IP publica dedicada')
  }
  return false
}

module.exports = {
  esTrial,
  assertPuedeTomarIpPublica,
  salirDeTrial,
  aplicaAlRol,
  resolverIsTrial
}
