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

/**
 * `bloquear` toma un `FOR UPDATE` sobre la fila del usuario, y solo tiene sentido
 * dentro de una transaccion (por eso el `trx !== db`).
 *
 * Lo necesita `assertPuedeCrearVm` y no el resto: contar y despues insertar es una
 * carrera de manual. Dos altas simultaneas de la misma cuenta leen las dos "tiene
 * 0 VMs" -- MariaDB en REPEATABLE READ no lo impide-- y las dos pasan un tope de 1.
 * Con el candado sobre `users`, la segunda espera a que la primera termine y ahi si
 * cuenta 1. Es la misma tactica que `hostCapacity.topes({ bloquear: true })`, pero
 * sobre la fila del usuario en vez de una fila global de ajustes: dos usuarios
 * distintos no tienen por que esperarse.
 */
async function esTrial (userId, trx = db, { bloquear = false } = {}) {
  const q = trx('users').where({ id: userId }).select('is_trial')
  if (bloquear && trx !== db) q.forUpdate()
  const fila = await q.first()
  if (!fila) throw ApiError.notFound(`No existe el usuario ${userId}`)
  return Boolean(fila.is_trial)
}

/**
 * Puerta de las dos operaciones que le dan una IP publica a una VM: el alta y el
 * resize que la agrega. Pregunta por el DUEÑO de la VM y no por quien manda el
 * pedido, que no son lo mismo cuando el que edita es un administrador.
 *
 * El mensaje --que vive en i18n-- da las dos salidas en vez de negar y punto:
 * comprar creditos habilita la opcion sola, y si de verdad hace falta antes, un
 * ticket de soporte. Sin eso el usuario no tiene forma de saber que el bloqueo
 * tiene una puerta, ni cual.
 *
 * ------------------------------------------------------------------------
 * LA EXCEPCION DEL SUPERADMINISTRADOR
 * ------------------------------------------------------------------------
 *
 * `puedeExceptuar` es del ACTOR --el permiso `network.public_ip.manage`-- y
 * `pidioExcepcion` es lo que vino en el pedido. Hacen falta LOS DOS, porque un
 * permiso no es un acto: si alcanzara con tenerlo, el checkbox de IP publica
 * pasaria a significar otra cosa para el superadmin en TODAS las VMs --incluida
 * la suya y la de un cliente que ya pago, donde la excepcion ni siquiera hace
 * falta-- y la bitacora terminaria registrando excepciones que su autor no sabe
 * que provoco. Con el pedido explicito, todo lo que hoy funciona recorre el
 * mismo camino: el campo ausente es el default, y el default es la regla.
 *
 * Que las cuatro respuestas vivan aca --y no repartidas entre la ruta y el
 * servicio-- es lo mismo que hace que el predicado y el assert vivan juntos: una
 * segunda version de esta regla escrita en otro archivo es una que se
 * desincroniza.
 *
 * Devuelve `{ excepcionUsada }` y no `true` porque quien llama tiene que poder
 * auditar la excepcion que se uso DE VERDAD --dueño trial Y flag-- sin volver a
 * preguntar `is_trial` por su cuenta, que seria justamente esa segunda version.
 * Un flag mandado de mas sobre un dueño que ya pago no ensucia la bitacora.
 *
 * Lo que la excepcion NO destraba: `networkSettings.assertPuedeOfrecerIpPublica`.
 * Con la oferta del panel apagada no hay direccion para nadie, y el superadmin
 * que quiera una la enciende con este mismo permiso. Por eso el campo se llama
 * `override_trial_ip` y no `override_ip`.
 */
async function assertPuedeTomarIpPublica (userId, trx = db, { puedeExceptuar = false, pidioExcepcion = false } = {}) {
  if (!(await esTrial(userId, trx))) return { excepcionUsada: false }

  if (!pidioExcepcion) {
    // Dos textos distintos para la misma regla, y esa es la mitad del arreglo:
    // el del cliente habla de recargar creditos, y leido por un administrador
    // manda a resolver una falta de saldo que no existe. Paso de verdad.
    throw puedeExceptuar
      ? ApiError.badRequestKey('errors.vm.trialNoPublicIpAdmin', { userId })
      : ApiError.badRequestKey('errors.vm.trialNoPublicIp')
  }

  // La ruta ya rebota el pedido de quien no puede, antes de llegar hasta aca.
  // Esto es el invariante para el proximo llamador, que puede no acordarse.
  if (!puedeExceptuar) {
    throw ApiError.forbidden('Hacer una excepcion a la regla de cuentas de prueba para entregar una IP publica dedicada es atribucion exclusiva de un superadministrador')
  }

  return { excepcionUsada: true }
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

  // Y sus VMs dejan de ser de prueba. Esta linea es la que vuelve segura a toda
  // la funcion de borrado automatico: `created_by_trial` es una marca de
  // procedencia, y una marca de procedencia que nadie apaga es una bomba de
  // tiempo. Sin esto, un cliente que pago hace seis meses y un dia se queda en
  // cero perderia su maquina porque nacio durante la prueba -- por una decision
  // que tomamos nosotros y que el ya habia dejado atras pagando.
  //
  // Va sin condicion de estado y para TODAS sus VMs: si alguna estaba suspendida
  // con fecha puesta, el pago tambien la salva. `liftSuspension` la va a reanimar
  // en el mismo ciclo, y llegar ahi con la sentencia todavia escrita seria una
  // carrera perdida por el usuario.
  await trx('vms')
    .where({ owner_user_id: userId, created_by_trial: true })
    .update({ created_by_trial: false, trial_delete_after: null, updated_at: trx.fn.now() })
}

/**
 * Cuantas VMs tiene la cuenta. TODAS: no filtra por estado ni por
 * `admin_suspended`, y esa es la decision que hace que el tope sirva.
 *
 * Es el mismo criterio que `hostCapacity.comprometido` y por el mismo motivo: una
 * VM apagada tiene el disco reservado igual, y una suspendida por deuda tambien
 * -- `suspendForDebt` solo marca la fila, no libera nada--. Contar solo las activas
 * (como hace `vpnEligibility.aplicarFiltroVmPrivadaActiva`, que persigue otra cosa)
 * dejaria a un trial insolvente creando VMs para siempre: se queda sin saldo, el
 * sistema le apaga la VM, deja de contar, crea otra. Es literalmente el incidente
 * que este tope existe para evitar.
 */
async function contarVms (userId, trx = db) {
  const fila = await trx('vms').where({ owner_user_id: userId }).count({ total: 'id' }).first()
  return Number(fila.total || 0)
}

/**
 * Puerta de las dos operaciones que le pueden dar una VM mas a una cuenta: el alta
 * y la transferencia.
 *
 * El tope sale de `app_settings.trial_max_vms` y `0` significa sin tope, la misma
 * convencion que los topes de recarga. Se lee DENTRO de la transaccion a proposito:
 * lo que decide es lo que hay cuando se inserta, no lo que habia cuando el
 * formulario se dibujo.
 *
 * 409 y no 400, igual que `hostCapacity.assertCabe`: el pedido esta bien formado,
 * lo que falta es lugar.
 */
async function assertPuedeCrearVm (userId, trx = db) {
  if (!(await esTrial(userId, trx, { bloquear: true }))) return true

  const ajustes = await trx('app_settings').where({ id: 1 }).select('trial_max_vms').first()
  // Sin fila --base a medio migrar-- manda el default de la columna. Es el mismo
  // criterio defensivo de `routes/settings.js`: que falte un ajuste no puede
  // volverse un limite de cero, que seria un panel donde nadie puede crear nada.
  const tope = ajustes ? Number(ajustes.trial_max_vms) : 1
  if (tope <= 0) return true

  const tiene = await contarVms(userId, trx)
  if (tiene < tope) return true

  throw ApiError.conflictKey('errors.vm.trialMaxVms', { tope: String(tope) })
}

/**
 * Que planes puede elegir una cuenta de prueba.
 *
 * Se pregunta por el DUEÑO y no por quien manda el pedido, igual que el resto de
 * las reglas de este archivo: el plan lo va a pagar --o no-- la cuenta que recibe
 * la VM. Un administrador que quiera darle una maquina grande a un trial le apaga
 * el flag de la cuenta, que es la decision explicita.
 *
 * `plan` es la fila ya leida y no un id: quien llama la acaba de traer para
 * resolver el tamaño y la tarifa, y volver a buscarla seria una consulta de mas
 * dentro del alta.
 */
async function assertPuedeUsarPlan (userId, plan, trx = db) {
  // Sin plan es una VM a medida, que solo arma un administrador. Y un
  // `trial_allowed` ausente --una fila leida con un select parcial-- se trata
  // como permitido: el default de la columna es `true`, asi que un plan sin el
  // dato no puede volverse prohibido por accidente.
  if (!plan || plan.trial_allowed === undefined || Boolean(plan.trial_allowed)) return true
  if (!(await esTrial(userId, trx))) return true
  throw ApiError.badRequestKey('errors.vm.trialPlanNotAllowed', { plan: plan.name })
}

/**
 * Las VMs de prueba a las que se les vencio el plazo.
 *
 * El predicado vive aca --y no suelto en el barrido de `server.js`-- por lo mismo
 * que el resto: una segunda version de esta condicion escrita en otro archivo es
 * una que se desincroniza el dia que se agregue una excepcion.
 *
 * Cada filtro tapa un agujero distinto:
 *
 *   - `created_by_trial` y no el `is_trial` del dueño: la marca la limpia
 *     `salirDeTrial` al pagar, asi que preguntar por la VM ya contesta lo mismo
 *     sin el join, y ademas respeta la procedencia de una VM transferida.
 *   - `admin_suspended`: el disparador es la suspension, no la fecha. La fecha
 *     sola no alcanza porque puede haber quedado escrita de una suspension
 *     anterior; las dos juntas dicen "sigue caida y ya se le acabo el plazo".
 *   - `managed`: las VMs adoptadas del host no las creo el panel y no le
 *     corresponde borrarlas, aunque su dueño resulte ser un trial.
 *   - `last_known_state`: una VM en pleno alta o en pleno borrado tiene una
 *     operacion en curso. `beginOp` lo rechazaria igual con un 409, pero pedirlo
 *     aca evita el ruido de un error por pasada.
 */
async function vmsDePruebaVencidas (trx = db) {
  return trx('vms')
    .where({ created_by_trial: true, admin_suspended: true, managed: true })
    .whereNotNull('trial_delete_after')
    // La comparacion va EN SQL: el host esta en UTC-3 y el driver devuelve los
    // TIMESTAMP con ese desfasaje adentro, asi que compararlos en Node da tres
    // horas de diferencia. Es la nota 2 del encabezado de `billing.js`.
    .whereRaw('trial_delete_after < NOW()')
    .whereNotIn('last_known_state', ['provisioning', 'deleting'])
    .select('id', 'name', 'ip_pool_id', 'owner_user_id')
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
  contarVms,
  assertPuedeCrearVm,
  assertPuedeUsarPlan,
  vmsDePruebaVencidas,
  salirDeTrial,
  aplicaAlRol,
  resolverIsTrial
}
