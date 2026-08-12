'use strict'

const config = require('../config')
const db = require('../db/knex')
// Sin ciclo: `trialAccounts` solo depende de la base y de los errores, no de
// facturacion. Si algun dia lo hiciera, este `require` es el que se rompe.
const trialAccounts = require('./trialAccounts')
const { ApiError } = require('../utils/errors')
const { HORAS_MES } = require('../utils/schemas')

/**
 * Creditos y facturacion.
 *
 * Reemplaza al viejo sistema de cuotas: lo que limita a un usuario ya no es un
 * tope de vCPU/RAM/disco sino su saldo. Cada VM consume `hourly_rate` creditos
 * por hora **mientras existe**, encendida o apagada, porque su disco y su IP
 * publica siguen ocupados igual. Al caer por debajo del umbral, las VMs del
 * usuario se suspenden.
 *
 * La tarifa se guarda POR HORA pero se cobra POR SEGUNDO: `settleVm` prorratea
 * los segundos transcurridos, asi que una VM que vivio 7 minutos paga 7 minutos.
 * "Por hora" es la unidad en la que esta escrito el precio, no el tamaño del
 * bloque que se cobra. El ciclo corre cada minuto (`config.billing`) y por eso
 * los cargos se acumulan en una fila de libro mayor por VM por dia; ver
 * `record` con `aggregateDaily`.
 *
 * De ahi sale tambien la unidad minima para CREAR: `assertCanAfford` pide saldo
 * para un ciclo -un minuto- y no para una hora, que es lo que pedia antes sin
 * ninguna razon que lo sostuviera.
 *
 * TRES DECISIONES QUE NO SON OBVIAS:
 *
 * 1. **La tarifa se congela al crear la VM** (`vms.hourly_rate`). Si se leyera
 *    del plan en cada cobro, cambiar el precio de un plan reescribiria
 *    retroactivamente lo que paga una VM que ya estaba andando.
 *
 * 2. **El tiempo transcurrido se calcula en SQL, nunca en Node.** MariaDB corre
 *    con `time_zone = SYSTEM` y el host esta en UTC-3: el driver devuelve los
 *    TIMESTAMP como Date etiquetados UTC pero con la hora local adentro, asi
 *    que `Date.now() - new Date(row.billed_until)` da **3 horas de mas**. Sobre
 *    una tarifa horaria eso es cobrar de mas en cada ciclo. `TIMESTAMPDIFF`
 *    compara los dos valores dentro de la base, donde la zona es consistente.
 *
 * 3. **Una VM suspendida no acumula cargos.** Si siguiera cobrando, un usuario
 *    sin saldo veria crecer una deuda que no puede frenar -sus VMs ya estan
 *    apagadas por el sistema-. La consecuencia de quedarse sin creditos es la
 *    suspension, no una deuda sin techo.
 */

const SECONDS_PER_HOUR = 3600

/** Un ciclo de cobro, medido en horas: la unidad minima con la que opera el panel. */
const HORAS_POR_CICLO = config.billing.cycleIntervalMs / 3_600_000

/**
 * El saldo que hace falta para dar de alta un recurso a esta tarifa: lo que
 * consume en UN CICLO.
 *
 * Antes eran sesenta ciclos, sin que nada lo dijera: `assertCanAfford` comparaba
 * contra la tarifa horaria pelada, o sea que exigia una hora entera de saldo. El
 * motivo del gate -no crear algo que el proximo ciclo apaga- nunca pidio tanto,
 * porque el ciclo corre cada minuto y el cobro se prorratea al segundo. Pedir un
 * ciclo es pedir exactamente lo que ese motivo necesita, ni mas ni menos, y es lo
 * que hace que se pueda crear una VM para usarla un minuto.
 *
 * Sale de `cycleIntervalMs` y no de un `1/60` escrito a mano para que las dos
 * cifras no puedan separarse: si un dia se espacia el ciclo, el gate se sigue
 * justificando solo. La contracara -que ese intervalo ya no es un knob puramente
 * de cadencia- esta anotada donde se configura, en `config/index.js`.
 */
function montoMinimoParaCrear (hourlyRate) {
  return hourlyRate * HORAS_POR_CICLO
}

/**
 * Los precios por unidad, cacheados en memoria.
 *
 * Es una fila unica que solo cambia cuando un superadmin toca la pantalla de
 * precios, y se leia de la base en cada ciclo de cobro (uno por minuto) y en
 * cada calculo de tarifa. El TTL es corto igual, por si un dia hay mas de un
 * proceso: la escritura invalida el cache local pero no el del vecino.
 *
 * Dentro de una transaccion se lee siempre de la base: ahi el punto es ver el
 * estado consistente de ESA transaccion, no el mas rapido.
 */
const SETTINGS_TTL_MS = 60_000
let settingsCache = null

async function getSettings (trx = db) {
  if (trx !== db) {
    const row = await trx('billing_settings').where({ id: 1 }).first()
    if (!row) throw new Error('Falta la fila 1 de billing_settings (¿corrio la migracion?)')
    return row
  }

  if (settingsCache && settingsCache.expiresAt > Date.now()) return settingsCache.row

  const row = await db('billing_settings').where({ id: 1 }).first()
  if (!row) throw new Error('Falta la fila 1 de billing_settings (¿corrio la migracion?)')
  settingsCache = { row, expiresAt: Date.now() + SETTINGS_TTL_MS }
  return row
}

/** La llama `PUT /billing/settings` para que el precio nuevo rija en el acto. */
function invalidateSettings () {
  settingsCache = null
}

/**
 * Precio horario de la IP publica dedicada para una VM.
 *
 * El plan puede pisar el global, pero solo si lo dice explicitamente: `NULL`
 * significa "seguime el global" y NO "sale 0". Es la diferencia entre un plan
 * que no opina -y que acompaña cualquier cambio futuro del precio base- y uno
 * que decidio regalar la IP. Colapsar las dos cosas en un unico 0 haria que
 * subir el global no alcanzara a ningun plan.
 *
 * Las VMs a medida (sin plan) usan siempre el global: no hay plan del cual
 * heredar. Por eso un resize -que convierte la VM en a medida- la devuelve al
 * precio global, aunque su plan anterior tuviera la IP mas barata.
 */
function publicIpRate (plan, settings) {
  if (plan && plan.price_per_public_ip_hour !== null && plan.price_per_public_ip_hour !== undefined) {
    return Number(plan.price_per_public_ip_hour)
  }
  return Number(settings.price_per_public_ip_hour)
}

/**
 * Tarifa horaria de una red VPN.
 *
 * Global y sin override por plan, a diferencia de la IP publica: una red VPN no
 * cuelga de ninguna VM y por lo tanto de ningun plan, asi que no hay de quien
 * heredar. Se cobra POR RED y no por peer porque el peer es un archivo `.conf`
 * mientras que la red es la que reserva un bloque del rango finito y escribe en
 * el kernel del host; cobrar por peer ademas haria que la factura se mueva cada
 * vez que alguien suma un telefono.
 */
function vpnNetworkRate (settings) {
  return Number(settings.price_per_vpn_network_hour)
}

/**
 * Tarifa horaria de una VM. Con plan, la del plan; sin plan (VM a medida que
 * arma un administrador), la suma de los precios por unidad.
 */
function rateFor ({ plan, vcpus, memoryMb, diskGb, hasPublicIp, exempt = false }, settings) {
  // Sin cargo: infraestructura propia de la casa. Devuelve 0 antes de mirar
  // nada mas, asi la VM queda fuera del barrido de cobro (que filtra por
  // `hourly_rate <> 0`).
  if (exempt) return 0

  // La IP publica dedicada se cobra APARTE, tenga plan o no. El plan pone el
  // computo; la IP es un recurso escaso e independiente -no se fabrican IPv4
  // nuevas- y una VM en NAT compartida no la usa. Antes esto vivia dentro del
  // calculo por unidad y un `if (plan) return` lo salteaba: todas las VMs con
  // plan tenian su IP gratis.
  const ip = hasPublicIp ? publicIpRate(plan, settings) : 0

  if (plan) return Number(plan.price_per_hour) + ip

  return (
    Number(settings.price_per_vcpu_hour) * vcpus +
    Number(settings.price_per_gb_ram_hour) * (memoryMb / 1024) +
    Number(settings.price_per_gb_disk_hour) * diskGb +
    ip
  )
}

async function getBalance (userId, trx = db) {
  const row = await trx('users').where({ id: userId }).select('credits').first()
  if (!row) throw ApiError.notFound(`No existe el usuario ${userId}`)
  return Number(row.credits)
}

/**
 * Movimiento de saldo. Es el UNICO camino por el que `users.credits` cambia:
 * cada peso que entra o sale queda reflejado en el libro mayor. Si alguna vez el
 * saldo no cuadra con la suma del ledger, es que alguien escribio la columna por
 * afuera de aca.
 *
 * `aggregateDaily` acumula el movimiento en UNA fila por (usuario, VM, dia) en
 * vez de insertar una nueva. Lo usa solo `settleVm`: con el ciclo corriendo cada
 * minuto, una fila por cobro son 1440 filas por VM por dia -medio millon al año-
 * y la pantalla de Movimientos deja de servir para lo unico que sirve, que es
 * entender por que se movio el saldo. El invariante no cambia: la suma del
 * ledger sigue siendo igual al saldo, solo que el cargo del dia viene sumado.
 *
 * Las recargas y los ajustes NUNCA se agregan (van con `period_date` en NULL, y
 * MariaDB trata los NULL como distintos en el UNIQUE): cada uno es un evento con
 * su motivo y colapsarlos perderia informacion real.
 */
async function record (userId, { amount, kind, vmId = null, vmName = null, vpnNetworkId = null, vpnNetworkName = null, description = null, actorId = null, aggregateDaily = false }, trx = db) {
  // Se redondea a la escala de las columnas ACA, una sola vez, y el mismo valor
  // va al saldo y al libro. Si se dejara pasar el float crudo, MariaDB lo
  // redondearia por separado en cada lado -- una vez sumandolo a un saldo de dos
  // digitos y otra a un cargo de seis decimales-- y los dos acumuladores
  // derivarian un ULP cada tanto. Con cobros de 0.000114 por minuto, esa deriva
  // se paga 525.000 veces al año.
  amount = Number(Number(amount).toFixed(6))

  await trx('users').where({ id: userId }).increment('credits', amount)
  const balance = await getBalance(userId, trx)

  const row = {
    user_id: userId,
    amount,
    balance_after: balance,
    kind,
    vm_id: vmId,
    vm_name: vmName,
    vpn_network_id: vpnNetworkId,
    vpn_network_name: vpnNetworkName,
    // La clave de agregacion. Es un texto NOT NULL y no una columna de id
    // porque el UNIQUE que agrupa los cargos del dia tiene que poder distinguir
    // "esta VM", "esta red VPN" y "ningun recurso" sin que ninguna de sus
    // columnas sea NULL: MariaDB trata los NULL como distintos dentro de un
    // UNIQUE, asi que una columna nula ahi adentro desactiva el agrupamiento en
    // silencio y vuelven las 1440 filas por dia. Los movimientos que NO deben
    // agregarse (recargas, ajustes) siguen usando `period_date` NULL para eso,
    // que es donde el NULL si expresa lo que queremos.
    subject_key: vmId ? `vm:${vmId}` : (vpnNetworkId ? `vpn:${vpnNetworkId}` : ''),
    description,
    actor_user_id: actorId
  }

  if (!aggregateDaily) {
    await trx('credit_transactions').insert(row)
    return balance
  }

  // Upsert y no SELECT+UPDATE: el ciclo periodico y un `settleVm` disparado por
  // un borrado, un resize o una transferencia pueden coincidir, y con dos pasos
  // los dos verian "no existe" e insertarian, chocando contra el UNIQUE.
  //
  // `balance_after` de una fila agregada queda siendo el saldo tras su ULTIMO
  // cargo, no tras el primero. Por eso `updated_at` y por eso `getLedger` ordena
  // por el: si no, la fila del dia quedaria clavada en la posicion de su
  // creacion mostrando un saldo posterior al de las filas que tiene encima.
  await trx('credit_transactions')
    .insert({ ...row, period_date: trx.raw('CURDATE()') })
    .onConflict(['user_id', 'subject_key', 'kind', 'period_date'])
    .merge({
      amount: trx.raw('credit_transactions.amount + ?', [amount]),
      balance_after: balance,
      description,
      updated_at: trx.fn.now()
    })

  return balance
}

/**
 * `exitTrial` saca a la cuenta del trial EN LA MISMA TRANSACCION que el
 * movimiento de saldo.
 *
 * Existe porque con la pasarela apagada (`topup_mode = 'manual'`) el webhook no
 * corre nunca, y `trialAccounts.salirDeTrial()` se queda sin su unico llamador
 * automatico: la cuenta de prueba quedaria atrapada con todos sus limites y sin
 * ninguna forma de salir.
 *
 * Va adentro de la transaccion por el mismo motivo que en el webhook: separarlo
 * dejaria el instante "el saldo entro pero la cuenta sigue siendo trial", que es
 * justo cuando la persona va a probar si se le habilito lo que compro.
 *
 * QUIEN decide que corresponde no es este servicio: es `debeSalirDeTrial()` en
 * `routes/billing.js`, que exige recarga positiva y deliberada. Aca solo se
 * ejecuta lo ya decidido.
 */
async function topUp (userId, amount, { kind = 'topup', description = null, actorId = null, exitTrial = false } = {}) {
  if (!Number.isFinite(amount) || amount === 0) throw ApiError.badRequest('El monto debe ser distinto de cero')
  if (kind === 'topup' && amount < 0) throw ApiError.badRequest('Una recarga no puede ser negativa: usá kind="adjustment"')

  return db.transaction(async (trx) => {
    const balance = await record(userId, { amount, kind, description, actorId }, trx)
    if (exitTrial) await trialAccounts.salirDeTrial(userId, trx)
    // Recargar puede sacar al usuario del rojo: si sus VMs estaban suspendidas
    // por falta de saldo, se reanudan solas. Que haya que pedirle a un
    // administrador que las despierte despues de pagar no tendria sentido.
    //
    // `resumed` sube hasta la ruta para que reconcilie WireGuard y nftables:
    // este servicio no habla con el kernel, igual que no habla con libvirt.
    const resumed = amount > 0 ? await resumeIfSolvent(userId, trx) : { vms: [], networks: [] }
    return { balance, resumed }
  })
}

async function getLedger (userId, { page = 1, limit = 50 } = {}) {
  const rows = await db('credit_transactions')
    .where({ user_id: userId })
    // Por `updated_at` y no por `id`: la fila del consumo de hoy se creo a las
    // 00:00 pero se sigue actualizando cada minuto, y ordenada por id quedaria
    // sepultada bajo movimientos posteriores mostrando un `balance_after` mas
    // nuevo que el de las filas de arriba. El `id` desempata lo del mismo
    // instante y mantiene el orden estable.
    .orderByRaw('COALESCE(updated_at, created_at) DESC, id DESC')
    .limit(limit).offset((page - 1) * limit)
  const [{ total }] = await db('credit_transactions').where({ user_id: userId }).count({ total: 'id' })
  return { rows, total: Number(total) }
}

/**
 * Resumen de facturacion de un usuario: saldo, gasto por hora y autonomia.
 *
 * `runway_hours` es lo que el panel muestra como "te queda X" y es la cifra que
 * de verdad le importa al usuario -mas que el saldo suelto, que sin el consumo
 * al lado no dice nada-.
 */
async function getSummary (userId) {
  const [balance, settings] = await Promise.all([getBalance(userId), getSettings()])
  const row = await db('vms')
    .where({ owner_user_id: userId })
    .select(
      db.raw('COUNT(*) AS vms'),
      db.raw('COALESCE(SUM(CASE WHEN admin_suspended = 0 THEN hourly_rate ELSE 0 END), 0) AS burn'),
      db.raw('COALESCE(SUM(vcpus), 0) AS vcpus'),
      db.raw('COALESCE(SUM(memory_mb), 0) AS memory_mb'),
      db.raw('COALESCE(SUM(disk_gb), 0) AS disk_gb')
    )
    .first()

  // El consumo de las redes VPN entra en el burn, o el "te queda X" del panel
  // mentiria por lo bajo: mostraria una autonomia calculada sobre una parte del
  // gasto y el saldo se agotaria antes de lo anunciado.
  const vpnRow = await db('vpn_networks')
    .where({ owner_user_id: userId })
    .select(
      db.raw('COUNT(*) AS networks'),
      db.raw('COALESCE(SUM(CASE WHEN admin_suspended = 0 THEN hourly_rate ELSE 0 END), 0) AS burn')
    )
    .first()

  const burn = Number(row.burn) + Number(vpnRow.burn)
  const usable = balance - Number(settings.suspend_below)
  return {
    balance,
    currency: settings.currency,
    // Donde va la etiqueta respecto del numero. Va junto con `currency` porque
    // las dos son la MISMA decision: como se escribe un importe en este panel.
    currency_position: settings.currency_position || 'suffix',
    // Si la cuenta todavia no pago. Va aca y no en `/auth/me` por dos motivos:
    // esta respuesta ya es "las condiciones economicas de esta cuenta", que es
    // exactamente lo que el trial es; y agregarlo al usuario de la sesion
    // arrastraria la trampa de `sameUser()` en el store del frontend, donde un
    // campo nuevo que no se compare se queda pegado en `sessionStorage`.
    //
    // Lo necesita el asistente de alta para avisar que la maquina se borra si la
    // cuenta se queda sin saldo. `plans.selectable` no alcanza para eso: si todos
    // los planes admiten trials, ninguno trae el motivo y el aviso no saldria.
    is_trial: await trialAccounts.esTrial(userId),
    suspend_below: Number(settings.suspend_below),
    // Cuanto saldo hace falta por cada credito/hora de tarifa para poder crear.
    // Va aca por el mismo motivo que `suspend_below`: el asistente de alta
    // calcula su propio "te alcanza" y sin este numero tendria que hardcodear la
    // cadencia del ciclo, que vive en una variable de entorno del backend que el
    // navegador no puede leer.
    min_hours_to_create: HORAS_POR_CICLO,
    hourly_burn: burn,
    minute_burn: burn / 60,
    daily_burn: burn * 24,
    // 730 h (365*24/12) y no 24*30: es el mismo mes promedio con el que el panel
    // muestra el precio de los planes. Con 720 el "gasto mensual" del tablero no
    // coincidia con la suma de los precios de las VMs y parecia un error de
    // calculo.
    monthly_burn: burn * HORAS_MES,
    // Sin consumo no hay autonomia que calcular: `null` es "indefinido", y el
    // panel lo muestra como ∞ en vez de inventar un numero enorme.
    runway_hours: burn > 0 ? Math.max(0, usable / burn) : null,
    usage: {
      vms: Number(row.vms),
      vcpus: Number(row.vcpus),
      memory_mb: Number(row.memory_mb),
      disk_gb: Number(row.disk_gb),
      vpn_networks: Number(vpnRow.networks)
    }
  }
}

/**
 * Puerta de entrada al alta y al resize: sin saldo para al menos un ciclo de
 * cobro, no se crea. Cobrar por adelantado no aplica -el modelo es vencido-,
 * pero dejar crear una VM que se va a suspender en el proximo ciclo es peor
 * que negarla ahora con un mensaje claro.
 *
 * Cuanto es "un ciclo" lo decide `montoMinimoParaCrear`; con la cadencia de un
 * minuto de hoy, la unidad minima para crear es el minuto.
 */
async function assertCanAfford (userId, hourlyRate, trx = db) {
  if (hourlyRate <= 0) return true
  const [balance, settings] = await Promise.all([getBalance(userId, trx), getSettings(trx)])
  const usable = balance - Number(settings.suspend_below)
  const requerido = montoMinimoParaCrear(hourlyRate)
  if (usable < requerido) {
    throw ApiError.paymentRequiredKey(
      'errors.credits.insufficient',
      // Seis decimales y no cuatro: con la cadencia de un minuto lo exigido es
      // 1/60 de la tarifa horaria, y el plan mas barato redondeado a cuatro se
      // leeria como "hacen falta 0.0001" -o directamente 0.0000-. Es la misma
      // escala con la que el panel guarda el dinero.
      { necesario: requerido.toFixed(6), moneda: settings.currency, disponible: usable.toFixed(6) },
      { balance, required: requerido }
    )
  }
  return true
}

/**
 * Exige que el usuario esté POR ENCIMA del umbral, sin mirar ninguna tarifa.
 *
 * Es la pregunta distinta de `assertCanAfford`: aquella pide saldo para un ciclo
 * de un recurso NUEVO, esta pide simplemente estar en verde. La usan las
 * operaciones que reviven o habilitan algo que ya existe -- reanudar una VM
 * suspendida por deuda, levantar una red VPN-- donde no hay tarifa nueva que
 * costear pero tampoco tiene sentido encender lo que el proximo ciclo apaga.
 *
 * Mismo criterio que `findInsolventUsers`: estar EN el umbral ya es estar
 * afuera.
 */
async function assertSolvent (userId, trx = db) {
  const [balance, settings] = await Promise.all([getBalance(userId, trx), getSettings(trx)])
  const limite = Number(settings.suspend_below)
  if (balance <= limite) {
    throw ApiError.paymentRequiredKey(
      'errors.credits.mustBePositive',
      // Seis decimales por lo mismo que `assertCanAfford`: a la escala del
      // minuto, cuatro convierten un saldo real en "0.0000".
      { saldo: balance.toFixed(6), moneda: settings.currency, limite: limite.toFixed(6) },
      { balance, required: limite }
    )
  }
  return true
}

/**
 * Suspende las VMs de los usuarios que quedaron por debajo del umbral.
 *
 * Reusa `admin_suspended`, el mismo mecanismo de la suspension manual: la VM no
 * puede encenderse hasta que la reanuden. El apagado real del dominio lo hace
 * quien llama (ver `chargeCycle`), porque este servicio no habla con libvirt.
 */
async function findInsolventUsers (trx = db) {
  const settings = await getSettings(trx)
  return trx('users')
    .join('roles', 'roles.id', 'users.role_id')
    // El Super Administrador queda fuera de la suspension AUTOMATICA. Sus VMs
    // son la infraestructura de la casa -en este host, el servidor de correo y
    // el panel de juegos-, y un saldo mal cargado no puede ser motivo para que
    // el sistema apague la produccion solo. Se le sigue cobrando y su saldo
    // puede quedar en rojo; lo que no ocurre es el apagado automatico. Para
    // suspenderlas hay que hacerlo a mano, que es una decision con una persona
    // atras.
    //
    // ATENCION: desde que el umbral incluye el cero (ver abajo) esta linea dejo
    // de ser una cortesia y paso a ser lo UNICO que impide que el dueño del
    // panel se autobloquee. El superadmin de este host tiene saldo 0.000000 y
    // sus VMs son exentas: sin este `whereNot`, el primer ciclo tras el cambio
    // le apagaria el servidor de correo y el panel de juegos.
    .whereNot('roles.slug', 'superadmin')
    // `<=` y no `<`: el umbral se alcanza AL LLEGAR, no al pasarse.
    //
    // Con `<` estricto, un saldo de exactamente 0 no era insolvente, asi que una
    // VM seguia encendida y cobrando hasta cruzar a negativo -- o sea que el
    // bloqueo llegaba un ciclo tarde y siempre con una deuda ya generada, por
    // chica que fuera. El umbral configurable se sigue respetando: si
    // `suspend_below` es -50 la regla sigue siendo "bloquear al llegar a -50",
    // no "bloquear en cero".
    .where('users.credits', '<=', settings.suspend_below)
    // Tiene que quedarle algo por suspender, sea una VM o una red VPN.
    //
    // Antes esto era un INNER JOIN a `vms`, y con la VPN facturable dejo de ser
    // correcto por partida doble: un usuario cuya unica deuda viene de una red
    // VPN no tenia ninguna fila en `vms` que lo trajera a esta consulta, asi que
    // acumulaba saldo negativo sin que nada lo frenara nunca. Van como EXISTS y
    // no como dos JOIN porque un join a dos tablas multiplica filas y obligaria
    // a un DISTINCT que oculta ese tipo de error en vez de evitarlo.
    .where((q) => q
      .whereExists((s) => s.select(1).from('vms')
        .whereRaw('vms.owner_user_id = users.id').where('vms.admin_suspended', 0))
      .orWhereExists((s) => s.select(1).from('vpn_networks')
        .whereRaw('vpn_networks.owner_user_id = users.id').where('vpn_networks.admin_suspended', 0))
    )
    .select('users.id', 'users.email', 'users.credits')
}

const SUSPEND_REASON = 'Sin créditos'
/**
 * El otro motivo por el que el sistema baja una red VPN, y va aparte del saldo a
 * proposito: son dos problemas distintos y el usuario tiene que poder leer cual
 * le toco. "Sin créditos" se arregla recargando; este se arregla teniendo una
 * VM privada andando, y decirle "sin créditos" a alguien con saldo de sobra
 * seria mandarlo a pagar algo que no le falta.
 */
const SUSPEND_REASON_VPN_SIN_VM = 'Sin máquinas privadas activas'

/**
 * Las VMs que NO devengan quedan afuera de la suspension por deuda.
 *
 * Antes suspendia todas las del usuario sin mirar la tarifa. Mientras el umbral
 * era `< 0` casi no se notaba, pero con el cero incluido pasa a ser frecuente:
 * un usuario con saldo 0 y una VM exenta -- una que alguien le regalo
 * explicitamente-- perderia justo la maquina que no le cuesta nada. Suspender
 * algo que no genera deuda no acerca el saldo a cero: solo rompe el servicio.
 */
async function suspendForDebt (userId, trx = db) {
  const vms = await trx('vms')
    .where({ owner_user_id: userId, admin_suspended: 0 })
    .where('billing_exempt', 0)
    .whereNot('hourly_rate', 0)
    .select('id', 'name', 'created_by_trial')
  if (!vms.length) return []
  await trx('vms')
    .whereIn('id', vms.map(v => v.id))
    .update({ admin_suspended: true, suspend_reason: SUSPEND_REASON, updated_at: trx.fn.now() })

  // Las de prueba ademas arrancan su cuenta regresiva. La suspension es el
  // vencimiento: una cuenta trial sin creditos es una prueba terminada, y sus VMs
  // ya no van a volver salvo que alguien pague.
  //
  // Se guarda la FECHA y no un contador: queda congelada al momento de la
  // suspension, asi que bajar el ajuste de 24 a 8 horas no le adelanta la
  // ejecucion a alguien a quien ya se le prometio un dia. Y el aviso por correo
  // puede decir el dia y la hora en vez de "en algun momento".
  //
  // Con el ajuste en 0 no se escribe nada y quedan suspendidas para siempre, como
  // cualquier otra: 0 es "no borrar nunca", la convencion del repo.
  const dePrueba = vms.filter((v) => v.created_by_trial).map((v) => v.id)
  if (dePrueba.length) {
    const horas = await horasParaBorrarVmDePrueba(trx)
    if (horas > 0) {
      await trx('vms').whereIn('id', dePrueba).update({
        // En SQL y no en Node: el host esta en UTC-3 y el driver devuelve los
        // TIMESTAMP con el desfasaje adentro. Ver la nota 2 del encabezado.
        trial_delete_after: trx.raw('NOW() + INTERVAL ? HOUR', [horas]),
        updated_at: trx.fn.now()
      })
    }
  }

  return vms
}

/**
 * Cuantas horas sobrevive una VM de prueba despues de que la suspenden. `0` = no
 * se borra nunca.
 *
 * Vive en `app_settings` y no en `billing_settings` aunque lo lea la facturacion:
 * es politica de cuentas, y esta tabla es de precios.
 *
 * (Este comentario decia que el motivo era que `quotes.pricing_snapshot` congela
 * la fila ENTERA de `billing_settings`. Ya no aplica: `routes/quotes.js` arma
 * `snapshot.settings` campo por campo, con ocho campos enumerados a mano. Una
 * columna nueva en `billing_settings` NO viaja en los presupuestos, asi que ese
 * argumento no puede volver a usarse para decidir donde va un ajuste.)
 */
async function horasParaBorrarVmDePrueba (trx = db) {
  const fila = await trx('app_settings').where({ id: 1 }).select('trial_delete_after_hours').first()
  // Sin fila manda el default de la columna, no un cero: que falte un ajuste no
  // puede convertirse en "borrar" ni en "no borrar nunca" por accidente.
  return fila ? Number(fila.trial_delete_after_hours) : 24
}

/**
 * Baja las redes VPN de un usuario sin saldo.
 *
 * A diferencia de las VMs, acá NO se filtra por tarifa: una red con
 * `hourly_rate = 0` -- las que ya existian cuando el servicio era gratis-- se
 * suspende igual. El motivo es que la VPN es un camino de acceso a las VMs, y
 * las VMs de un usuario sin saldo ya estan apagadas: dejarle el tunel abierto
 * hacia maquinas suspendidas no le sirve de nada y mantiene peers escritos en el
 * kernel del host, que es justo el recurso que se quiere liberar.
 */
async function suspendVpnForDebt (userId, trx = db) {
  const redes = await trx('vpn_networks')
    .where({ owner_user_id: userId, admin_suspended: 0 })
    .select('id', 'name')
  if (!redes.length) return []
  await trx('vpn_networks')
    .whereIn('id', redes.map(r => r.id))
    .update({ admin_suspended: true, suspend_reason: SUSPEND_REASON, updated_at: trx.fn.now() })
  return redes
}

/**
 * Levanta la suspension POR DEUDA cuando el usuario vuelve a estar en verde.
 *
 * Filtra por `suspend_reason`: una VM suspendida a mano por un administrador
 * -por abuso, por un tema legal- no se reanuda sola porque el dueño recargue.
 * Por el mismo motivo, una red bajada por no tener VMs privadas activas tampoco
 * revive con una recarga: su problema no era el saldo.
 */
async function resumeIfSolvent (userId, trx = db) {
  const settings = await getSettings(trx)
  const balance = await getBalance(userId, trx)
  // Simetrico del `<=` de `findInsolventUsers`: si estar EN el umbral alcanza
  // para suspender, tiene que hacer falta SUPERARLO para reanudar. Con `>=` una
  // recarga que dejara el saldo exactamente en el umbral despertaria las VMs
  // para que el ciclo siguiente las volviera a suspender, y el usuario veria sus
  // maquinas prenderse y apagarse solas.
  //
  // La forma del retorno es la misma en los dos caminos: quien llama hace
  // `resumed.networks.length` sin mirar si hubo salida temprana.
  if (balance <= Number(settings.suspend_below)) return { vms: [], networks: [] }

  const vms = await trx('vms')
    .where({ owner_user_id: userId, admin_suspended: 1, suspend_reason: SUSPEND_REASON })
    .select('id', 'name')
  if (vms.length) await liftSuspension(vms.map(v => v.id), trx)

  // Las redes VPN se reanudan por el mismo camino, o una recarga dejaria las
  // maquinas andando y el tunel para llegar a ellas caido -- que desde el lado
  // del usuario se ve como "pague y sigue sin funcionar".
  //
  // No se reanudan las que bajaron por `SUSPEND_REASON_VPN_SIN_VM`: esas se
  // arreglan reanudando una VM privada, no pagando, y `vpnService` las levanta
  // por su propio camino cuando la condicion vuelve a cumplirse.
  const redes = await trx('vpn_networks')
    .where({ owner_user_id: userId, admin_suspended: 1, suspend_reason: SUSPEND_REASON })
    .select('id', 'name')
  if (redes.length) await liftVpnSuspension(redes.map(r => r.id), trx)

  // Se devuelven las DOS cosas porque quien llama tiene que saber si hace falta
  // reconciliar el kernel. Marcar la fila no devuelve el tunel: el peer sigue
  // fuera de WireGuard hasta que alguien corre `syncAllPeers`, y el
  // reconciliador periodico tarda hasta 15 minutos. Ese era el "la VPN tarda en
  // responder cuando se reanuda la facturacion".
  return { vms, networks: redes }
}

/**
 * Levanta la suspension de unas redes VPN y reinicia su reloj de facturacion.
 *
 * Hermana de `liftSuspension`, y existe por la misma razon que aquella: una red
 * suspendida no devenga pero su `billed_until` se queda quieto, asi que sin el
 * reset se le cobraria de una todo el tiempo que estuvo caida. En la suspension
 * por saldo eso era el lazo que documenta `liftSuspension`: recarga → se
 * reanuda → el ciclo le cobra los dias suspendidos → vuelve al rojo.
 */
async function liftVpnSuspension (networkIds, trx = db) {
  if (!networkIds.length) return
  await trx('vpn_networks').whereIn('id', networkIds).update({
    admin_suspended: false,
    suspend_reason: null,
    billed_until: trx.fn.now(),
    updated_at: trx.fn.now()
  })
}

/**
 * Levanta la suspension de unas VMs y **reinicia su reloj de facturacion**.
 *
 * El reset de `billed_until` es la parte que importa. Una VM suspendida no
 * devenga -- `settleVm` corta si `admin_suspended`, y el barrido del ciclo la
 * excluye-- pero su `billed_until` se queda quieto donde estaba. Sin reiniciarlo,
 * al reanudarla `TIMESTAMPDIFF(SECOND, billed_until, NOW())` devuelve TODO el
 * tiempo que estuvo suspendida y se lo cobra de golpe.
 *
 * En el caso de la suspension por saldo eso era un lazo: el usuario recarga →
 * `resumeIfSolvent` le despierta las VMs → el ciclo siguiente le cobra los dias
 * suspendidos → vuelve a quedar en rojo → se las suspenden de nuevo. La recarga
 * se evaporaba sin que la VM llegara a estar util un minuto.
 *
 * Va en una sola funcion para que los dos caminos de reanudacion -- el
 * automatico de acá y el manual de `POST /vms/:id/resume` -- no puedan
 * divergir: cualquiera que olvide el reset reintroduce el mismo cobro.
 */
async function liftSuspension (vmIds, trx = db) {
  if (!vmIds.length) return
  await trx('vms').whereIn('id', vmIds).update({
    admin_suspended: false,
    suspend_reason: null,
    billed_until: trx.fn.now(),
    // La cuenta regresiva se cancela al reanimar. Sin esto, una VM que volvio a
    // andar porque el dueño recargo seguiria teniendo su sentencia escrita y el
    // barrido la borraria ANDANDO, que es el peor de los casos posibles: la
    // persona pago justamente para conservarla.
    //
    // Se limpia siempre y no solo en las de prueba: en una VM que no lo es la
    // columna ya vale NULL, asi que escribirlo no cambia nada y ahorra un `if`
    // que habria que acordarse de mantener.
    trial_delete_after: null,
    updated_at: trx.fn.now()
  })
}

/**
 * Cobra a UNA VM todo lo devengado hasta ahora y adelanta su `billed_until`.
 *
 * Se usa en el ciclo periodico y tambien en los tres momentos en que la VM
 * cambia de precio o de dueño -resize, transferencia y borrado-: en todos hay
 * que cerrar la cuenta con las condiciones viejas antes de aplicar las nuevas.
 */
async function settleVm (vmId) {
  // TIMESTAMPDIFF y no aritmetica en Node: ver la nota 2 del encabezado.
  const vm = await db('vms')
    .where({ id: vmId })
    .select(
      'id', 'name', 'owner_user_id', 'hourly_rate', 'admin_suspended',
      db.raw('TIMESTAMPDIFF(SECOND, billed_until, NOW()) AS elapsed_seconds')
    )
    .first()

  if (!vm || vm.admin_suspended || Number(vm.hourly_rate) <= 0) return null

  const seconds = Number(vm.elapsed_seconds)
  if (!Number.isFinite(seconds) || seconds <= 0) return null

  const amount = (seconds / SECONDS_PER_HOUR) * Number(vm.hourly_rate)
  if (amount <= 0) return null

  await db.transaction(async (trx) => {
    await record(vm.owner_user_id, {
      amount: -amount,
      kind: 'charge',
      vmId: vm.id,
      vmName: vm.name,
      // La descripcion habla del DIA y no de este cobro puntual, porque la fila
      // se comparte con los demas cobros de la misma VM en la misma fecha: poner
      // "0.0167 h" seria describir solo el ultimo minuto de un monto que
      // acumula 1440. La tarifa si es util y por eso queda.
      description: `consumo del día a ${Number(vm.hourly_rate).toFixed(6)}/h`,
      aggregateDaily: true
    }, trx)

    // Se adelanta por los MISMOS segundos cobrados, no a NOW(): entre el SELECT
    // de arriba y este UPDATE pasa tiempo real, y saltar a NOW() regalaria esa
    // fraccion en cada ciclo.
    await trx('vms').where({ id: vm.id })
      .update({ billed_until: trx.raw('billed_until + INTERVAL ? SECOND', [seconds]) })
  })

  return { vmId: vm.id, vmName: vm.name, userId: vm.owner_user_id, amount, seconds }
}

/**
 * Cobra a UNA red VPN lo devengado y adelanta su `billed_until`.
 *
 * Calcado de `settleVm`, incluidas sus dos sutilezas: el tiempo se mide con
 * `TIMESTAMPDIFF` DENTRO de la consulta -- restar `Date.now()` contra una
 * columna de MariaDB da 3 horas de mas en este host-- y el reloj se adelanta por
 * los MISMOS segundos cobrados y no a `NOW()`, porque entre el SELECT y el
 * UPDATE pasa tiempo real que se regalaria en cada ciclo.
 *
 * Una red suspendida no devenga, por el mismo motivo que una VM suspendida: si
 * el servicio no funciona, no se factura, y un usuario sin saldo no puede ver
 * crecer una deuda que ya no tiene forma de frenar.
 */
async function settleVpnNetwork (networkId) {
  const red = await db('vpn_networks')
    .where({ id: networkId })
    .select(
      'id', 'name', 'owner_user_id', 'hourly_rate', 'admin_suspended',
      db.raw('TIMESTAMPDIFF(SECOND, billed_until, NOW()) AS elapsed_seconds')
    )
    .first()

  if (!red || red.admin_suspended || Number(red.hourly_rate) <= 0) return null

  const seconds = Number(red.elapsed_seconds)
  if (!Number.isFinite(seconds) || seconds <= 0) return null

  const amount = (seconds / SECONDS_PER_HOUR) * Number(red.hourly_rate)
  if (amount <= 0) return null

  await db.transaction(async (trx) => {
    await record(red.owner_user_id, {
      amount: -amount,
      kind: 'charge',
      vpnNetworkId: red.id,
      vpnNetworkName: red.name,
      description: `red VPN, consumo del día a ${Number(red.hourly_rate).toFixed(6)}/h`,
      aggregateDaily: true
    }, trx)

    await trx('vpn_networks').where({ id: red.id })
      .update({ billed_until: trx.raw('billed_until + INTERVAL ? SECOND', [seconds]) })
  })

  return { vpnNetworkId: red.id, vpnNetworkName: red.name, userId: red.owner_user_id, amount, seconds }
}

/**
 * Un ciclo de cobro. Idempotente respecto del tiempo: cobra exactamente los
 * segundos transcurridos desde `billed_until` y lo adelanta esa misma cantidad,
 * asi que correrlo mas seguido o mas espaciado da el mismo total, y un ciclo
 * que falla no pierde ni duplica tiempo.
 *
 * Devuelve lo cobrado y las VMs que quedaron suspendidas, para que el llamador
 * (que si habla con libvirt) las apague.
 */
async function chargeCycle () {
  // Las VMs que NO devengan no se cobran, pero su reloj SI se adelanta. Si se
  // dejara quieto, el dia que empiecen a devengar se les cobraria de golpe todo
  // el tiempo que no lo hicieron -meses, en el caso de la infraestructura de la
  // casa-. Una linea acá evita una factura sorpresa imposible de explicar.
  //
  // Son DOS casos y no uno: las exentas (`billing_exempt`) y las que tienen
  // tarifa 0 sin estar exentas, que el barrido de abajo tampoco toca por el
  // `whereNot('hourly_rate', 0)`. Ese segundo caso existe de verdad: un resize
  // le puede poner tarifa a una VM que estaba en 0, y sin este adelanto arrastra
  // la deuda de toda su vida.
  await db('vms')
    .where((q) => q.where('billing_exempt', true).orWhere('hourly_rate', 0))
    .update({ billed_until: db.fn.now() })

  const pending = await db('vms')
    .whereNot('hourly_rate', 0)
    .where('admin_suspended', 0)
    .whereNotNull('billed_until')
    .pluck('id')

  const charges = []
  for (const id of pending) {
    const charge = await settleVm(id)
    if (charge) charges.push(charge)
  }

  // Las redes VPN, con el mismo tratamiento y por los mismos motivos: se les
  // adelanta el reloj a las que no devengan y se cobra a las que si.
  await db('vpn_networks')
    .where((q) => q.where('billing_exempt', true).orWhere('hourly_rate', 0))
    .update({ billed_until: db.fn.now() })

  const redesPendientes = await db('vpn_networks')
    .whereNot('hourly_rate', 0)
    .where('admin_suspended', 0)
    .whereNotNull('billed_until')
    .pluck('id')

  for (const id of redesPendientes) {
    const charge = await settleVpnNetwork(id)
    if (charge) charges.push(charge)
  }

  const suspended = []
  const suspendedNetworks = []
  const insolvent = await findInsolventUsers()
  for (const user of insolvent) {
    await db.transaction(async (trx) => {
      const vms = await suspendForDebt(user.id, trx)
      for (const vm of vms) suspended.push({ ...vm, userId: user.id, email: user.email })
      const redes = await suspendVpnForDebt(user.id, trx)
      for (const red of redes) suspendedNetworks.push({ ...red, userId: user.id, email: user.email })
    })
  }

  return { charges, suspended, suspendedNetworks }
}

module.exports = {
  getSettings,
  invalidateSettings,
  rateFor,
  publicIpRate,
  vpnNetworkRate,
  record,
  topUp,
  getLedger,
  getSummary,
  assertCanAfford,
  // Pura y sincrona, y por eso la unica mitad de la puerta de entrada que se
  // puede probar con numeros a mano. Ver `test/billing.test.js`.
  montoMinimoParaCrear,
  HORAS_POR_CICLO,
  assertSolvent,
  settleVm,
  settleVpnNetwork,
  chargeCycle,
  liftSuspension,
  liftVpnSuspension,
  // La usa `routes/payments.js`: acredita con `record` adentro de la transaccion
  // que aprueba el pago -- para que no exista el instante "aprobado sin saldo"--
  // y por eso tiene que reanudar aparte, cosa que `topUp` hace por su cuenta.
  resumeIfSolvent,
  // Los exporta para que las rutas distingan la suspension por deuda de la
  // manual sin repetir el literal: dos copias del mismo string en dos archivos
  // se desincronizan en cuanto alguien corrige la tilde.
  SUSPEND_REASON,
  SUSPEND_REASON_VPN_SIN_VM
}
