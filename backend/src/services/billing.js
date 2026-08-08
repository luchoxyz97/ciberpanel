'use strict'

const db = require('../db/knex')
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
async function record (userId, { amount, kind, vmId = null, vmName = null, description = null, actorId = null, aggregateDaily = false }, trx = db) {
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
    .onConflict(['user_id', 'vm_id', 'kind', 'period_date'])
    .merge({
      amount: trx.raw('credit_transactions.amount + ?', [amount]),
      balance_after: balance,
      description,
      updated_at: trx.fn.now()
    })

  return balance
}

async function topUp (userId, amount, { kind = 'topup', description = null, actorId = null } = {}) {
  if (!Number.isFinite(amount) || amount === 0) throw ApiError.badRequest('El monto debe ser distinto de cero')
  if (kind === 'topup' && amount < 0) throw ApiError.badRequest('Una recarga no puede ser negativa: usá kind="adjustment"')

  return db.transaction(async (trx) => {
    const balance = await record(userId, { amount, kind, description, actorId }, trx)
    // Recargar puede sacar al usuario del rojo: si sus VMs estaban suspendidas
    // por falta de saldo, se reanudan solas. Que haya que pedirle a un
    // administrador que las despierte despues de pagar no tendria sentido.
    if (amount > 0) await resumeIfSolvent(userId, trx)
    return balance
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

  const burn = Number(row.burn)
  const usable = balance - Number(settings.suspend_below)
  return {
    balance,
    currency: settings.currency,
    suspend_below: Number(settings.suspend_below),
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
      disk_gb: Number(row.disk_gb)
    }
  }
}

/**
 * Puerta de entrada al alta y al resize: sin saldo para al menos una hora, no
 * se crea. Cobrar por adelantado no aplica -el modelo es por hora vencida-,
 * pero dejar crear una VM que se va a suspender en el proximo ciclo es peor
 * que negarla ahora con un mensaje claro.
 */
async function assertCanAfford (userId, hourlyRate, trx = db) {
  if (hourlyRate <= 0) return true
  const [balance, settings] = await Promise.all([getBalance(userId, trx), getSettings(trx)])
  const usable = balance - Number(settings.suspend_below)
  if (usable < hourlyRate) {
    throw ApiError.paymentRequired(
      `Saldo insuficiente: hacen falta al menos ${hourlyRate.toFixed(4)} ${settings.currency} para una hora y hay ${usable.toFixed(4)} disponibles`,
      { balance, required: hourlyRate }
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
    .join('vms', 'vms.owner_user_id', 'users.id')
    .join('roles', 'roles.id', 'users.role_id')
    // El Super Administrador queda fuera de la suspension AUTOMATICA. Sus VMs
    // son la infraestructura de la casa -en este host, el servidor de correo y
    // el panel de juegos-, y un saldo mal cargado no puede ser motivo para que
    // el sistema apague la produccion solo. Se le sigue cobrando y su saldo
    // puede quedar en rojo; lo que no ocurre es el apagado automatico. Para
    // suspenderlas hay que hacerlo a mano, que es una decision con una persona
    // atras.
    .whereNot('roles.slug', 'superadmin')
    .where('users.credits', '<', settings.suspend_below)
    .where('vms.admin_suspended', 0)
    .distinct('users.id', 'users.email', 'users.credits')
}

const SUSPEND_REASON = 'Sin créditos'

async function suspendForDebt (userId, trx = db) {
  const vms = await trx('vms').where({ owner_user_id: userId, admin_suspended: 0 }).select('id', 'name')
  if (!vms.length) return []
  await trx('vms')
    .whereIn('id', vms.map(v => v.id))
    .update({ admin_suspended: true, suspend_reason: SUSPEND_REASON, updated_at: trx.fn.now() })
  return vms
}

/**
 * Levanta la suspension POR DEUDA cuando el usuario vuelve a estar en verde.
 *
 * Filtra por `suspend_reason`: una VM suspendida a mano por un administrador
 * -por abuso, por un tema legal- no se reanuda sola porque el dueño recargue.
 */
async function resumeIfSolvent (userId, trx = db) {
  const settings = await getSettings(trx)
  const balance = await getBalance(userId, trx)
  if (balance < Number(settings.suspend_below)) return []

  const vms = await trx('vms')
    .where({ owner_user_id: userId, admin_suspended: 1, suspend_reason: SUSPEND_REASON })
    .select('id', 'name')
  if (!vms.length) return []

  await liftSuspension(vms.map(v => v.id), trx)
  return vms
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

  const suspended = []
  const insolvent = await findInsolventUsers()
  for (const user of insolvent) {
    await db.transaction(async (trx) => {
      const vms = await suspendForDebt(user.id, trx)
      for (const vm of vms) suspended.push({ ...vm, userId: user.id, email: user.email })
    })
  }

  return { charges, suspended }
}

module.exports = {
  getSettings,
  invalidateSettings,
  rateFor,
  publicIpRate,
  getBalance,
  record,
  topUp,
  getLedger,
  getSummary,
  assertCanAfford,
  settleVm,
  chargeCycle,
  suspendForDebt,
  resumeIfSolvent,
  liftSuspension,
  SUSPEND_REASON
}
