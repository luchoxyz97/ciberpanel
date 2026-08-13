'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const audit = require('../middleware/audit')
const billing = require('../services/billing')
const libvirtDomain = require('../services/libvirtDomain')
const vpnEligibility = require('../services/vpnEligibility')
const wgEngine = require('../services/wgEngine')
const networkEngine = require('../services/networkEngine')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ok, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { ApiError } = require('../utils/errors')
const { UNIDADES_DE_PERIODO } = require('../utils/schemas')

/**
 * Creditos, movimientos y precios base.
 *
 * El saldo de un usuario (`users.credits`) solo cambia por
 * `services/billing.js`, que ademas deja la fila correspondiente en
 * `credit_transactions`. Ninguna ruta escribe esa columna directamente: si el
 * saldo no cuadra con la suma del libro mayor, es que alguien se salteo el
 * servicio.
 */

const router = express.Router()
router.use(authenticate)

/** Ver el saldo ajeno requiere `credits.read.all`; el propio alcanza con `.own`. */
function assertCanReadCredits (req, targetUserId) {
  if (req.user.id === targetUserId && req.user.permissions.includes('credits.read.own')) return
  if (req.user.permissions.includes('credits.read.all')) return
  throw ApiError.forbidden('No podés ver los créditos de otro usuario')
}

// --- Resumen y movimientos propios o de un tercero -------------------------

router.get('/me', asyncHandler(async (req, res) => {
  assertCanReadCredits(req, req.user.id)
  return ok(res, await billing.getSummary(req.user.id))
}))

router.get('/users/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  assertCanReadCredits(req, id)
  return ok(res, await billing.getSummary(id))
}))

router.get('/users/:id/transactions', asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  assertCanReadCredits(req, id)
  const page = pagination(req.query, { defaultLimit: 50 })
  const { rows, total } = await billing.getLedger(id, page)
  return ok(res, rows.map((r) => ({
    ...r,
    amount: Number(r.amount),
    balance_after: Number(r.balance_after)
  })), pageMeta(page, total))
}))

// --- Movimientos de saldo (personal) ---------------------------------------

const creditSchema = z.object({
  amount: z.coerce.number().refine((n) => n !== 0, 'El monto no puede ser cero'),
  kind: z.enum(['topup', 'adjustment', 'refund']).optional(),
  description: z.string().max(255).nullish(),
  // Casilla explicita del dialogo de creditos. Ver `debeSalirDeTrial`.
  exit_trial: z.boolean().optional()
})

/**
 * Solo una RECARGA POSITIVA Y DELIBERADA saca a una cuenta del trial.
 *
 * Sin pasarela, este es el unico camino que le queda a una cuenta de prueba para
 * dejar de serlo, asi que tiene que existir -- pero no puede ser automatico. El
 * webhook si puede permitirse serlo porque ahi hubo un pago verificado; una
 * acreditacion a mano puede ser un credito de cortesia, un reembolso o un
 * arreglo, y ninguno de esos deberia habilitar una IPv4 publica del pool de 17.
 *
 * Las tres condiciones, y por que ninguna sobra:
 *
 *   `exitTrial === true`  la persona lo tildo. Sin esto seria automatico.
 *   `amount > 0`          con la casilla tildada de una recarga anterior, un
 *                         ajuste negativo llegaria aca con la bandera puesta.
 *   `kind === 'topup'`    NO es redundante con `amount > 0`: un `refund`
 *                         positivo es devolverle plata a alguien, no cobrarle.
 *
 * El canje de un codigo promocional no pasa por aca a proposito: es saldo
 * gratis, y con un codigo publicado cualquiera se llevaria una IP publica.
 *
 * Pura y exportada para `test/billing.test.js`.
 */
function debeSalirDeTrial ({ amount, kind, exitTrial }) {
  return exitTrial === true && Number(amount) > 0 && kind === 'topup'
}

router.post('/users/:id/credits', authorize('credits.manage'), validate(creditSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const user = await db('users').where({ id }).first()
  if (!user) throw ApiError.notFound(`No existe el usuario ${id}`)

  // Un monto negativo no es una recarga: se exige nombrarlo `adjustment` para
  // que quitar saldo sea un acto deliberado y no un signo mal tipeado.
  const kind = req.body.kind || (req.body.amount > 0 ? 'topup' : 'adjustment')
  const salirDeTrial = debeSalirDeTrial({ amount: req.body.amount, kind, exitTrial: req.body.exit_trial })
  const { balance, resumed } = await billing.topUp(id, req.body.amount, {
    kind,
    description: req.body.description || null,
    actorId: req.user.id,
    exitTrial: salirDeTrial
  })

  // Si la recarga levantó redes VPN, hay que devolverlas al kernel AHORA.
  //
  // Marcar la fila no restituye el tunel: el peer sigue fuera de WireGuard y su
  // subred fuera de nftables hasta que alguien reconcilia, y el reconciliador
  // periodico corre cada 15 minutos. Desde el lado del usuario eso se ve como
  // "pagué y la VPN sigue sin andar", que es de las peores cosas que puede hacer
  // un panel que acaba de cobrar.
  if (resumed.networks.length) {
    await wgEngine.syncAllPeers().catch((err) =>
      console.error(`[vpn] no se pudieron reconciliar los peers tras la recarga del usuario ${id}: ${err.message}`))
    await networkEngine.syncAllRules().catch((err) =>
      console.error(`[vpn] no se pudo reconciliar el firewall tras la recarga del usuario ${id}: ${err.message}`))
  }

  await audit.record(req, {
    action: 'credits.movement',
    targetType: 'user',
    targetId: id,
    // `exit_trial` va en el detalle porque este endpoint ahora hace DOS cosas:
    // mueve saldo y puede cambiar el estado de la cuenta. Sin dejarlo asentado,
    // el cambio de `is_trial` quedaria sin rastro en la auditoria -- el otro
    // camino, `PATCH /users/:id`, si lo registra como `users.update`.
    details: { amount: req.body.amount, kind, balance, exit_trial: salirDeTrial }
  })

  // Recargar puede haber levantado la suspension por deuda (lo hace
  // `billing.topUp`). Las VMs quedan habilitadas para encenderse, pero NO se
  // encienden solas: el panel no decide por el usuario que estaba prendido
  // antes del corte.
  return ok(res, await billing.getSummary(id))
}))

// --- Precios base (superadmin) ---------------------------------------------

const settingsSchema = z.object({
  price_per_vcpu_hour: z.coerce.number().min(0).optional(),
  price_per_gb_ram_hour: z.coerce.number().min(0).optional(),
  price_per_gb_disk_hour: z.coerce.number().min(0).optional(),
  price_per_public_ip_hour: z.coerce.number().min(0).optional(),
  price_per_vpn_network_hour: z.coerce.number().min(0).optional(),
  currency: z.string().min(1).max(8).optional(),
  // Dónde va la etiqueta respecto del número: «créditos» va detrás y «$»
  // delante, y del texto no se puede deducir sin adivinar.
  currency_position: z.enum(['prefix', 'suffix']).optional(),
  /**
   * En qué unidad de tiempo se escribe y se muestra un precio en este panel.
   *
   * **No cambia lo que se cobra.** La tarifa se guarda por hora y se cobra
   * prorrateada por segundo; esto decide cómo se ESCRIBE. Un plan de 10 por mes
   * pasa a leerse 0,0137 por hora y sigue costando exactamente lo mismo. Ver el
   * docblock de `migrations/20260813000006_unidad_de_precio.js`.
   *
   * Va junto a `currency_position` porque es la misma clase de decisión: cómo se
   * escribe un importe en este panel. La lista sale de `utils/schemas.js` y no se
   * copia: dos listas que se separan hacen que una unidad válida acá sea inválida
   * en un presupuesto.
   */
  price_unit: z.enum(UNIDADES_DE_PERIODO).optional(),
  suspend_below: z.coerce.number().optional(),
  /**
   * Cuánta PLATA cuesta un crédito, y en qué moneda se cobra.
   *
   * `currency` (arriba) es la etiqueta libre de la unidad interna —hoy «$»— y
   * no denomina nada; `payment_currency` es la moneda real que cobra Mercado
   * Pago. No son lo mismo y el panel las muestra por separado a propósito.
   *
   * En 0, la compra no se ofrece: un precio en cero regalaría el saldo.
   */
  credit_price: z.coerce.number().min(0).optional(),
  payment_currency: z.string().trim().toUpperCase().length(3).optional(),
  min_topup_credits: z.coerce.number().min(0).optional(),
  max_topup_credits: z.coerce.number().min(0).optional(),
  /**
   * Cómo se carga saldo en este panel.
   *
   * `gateway` cobrar por pasarela · `manual` no cobrar por pasarela.
   *
   * El camino manual NO se elige acá: se DERIVA. Aparece si y sólo si la
   * pasarela no está disponible —apagada, sin token, o sin precio—, porque es un
   * respaldo y no una opción paralela.
   *
   * Y apagar la pasarela ACÁ, y no vaciando `MP_ACCESS_TOKEN`, es lo que deja el
   * barrido de pendientes andando: ver el docblock de
   * `migrations/20260811000002_modo_de_recarga.js`.
   */
  topup_mode: z.enum(['gateway', 'manual']).optional(),
  // Vacío se guarda como NULL, igual que `support_email` en routes/settings.js:
  // es lo que le permite a la tarjeta manual elegir entre el texto del operador
  // y el genérico sin tener que interpretar una cadena vacía en cada lectura.
  manual_topup_instructions: z.union([
    z.literal('').transform(() => null),
    z.null(),
    z.string().trim().max(2000)
  ]).optional()
})

function serializeSettings (row) {
  return {
    ...row,
    price_per_vcpu_hour: Number(row.price_per_vcpu_hour),
    price_per_gb_ram_hour: Number(row.price_per_gb_ram_hour),
    price_per_gb_disk_hour: Number(row.price_per_gb_disk_hour),
    price_per_public_ip_hour: Number(row.price_per_public_ip_hour),
    price_per_vpn_network_hour: Number(row.price_per_vpn_network_hour),
    suspend_below: Number(row.suspend_below),
    credit_price: Number(row.credit_price),
    min_topup_credits: Number(row.min_topup_credits),
    max_topup_credits: Number(row.max_topup_credits)
  }
}

router.get('/settings', authorize('plans.read'), asyncHandler(async (req, res) => {
  // Lo lee cualquiera que pueda ver planes: el alta a medida necesita los
  // precios por unidad para estimar el costo antes de confirmar.
  return ok(res, serializeSettings(await billing.getSettings()))
}))

router.put('/settings', authorize('billing.manage'), validate(settingsSchema), asyncHandler(async (req, res) => {
  await db('billing_settings').where({ id: 1 }).update({ ...req.body, updated_at: db.fn.now() })
  // El servicio los cachea un minuto: sin esto, el precio nuevo tardaría en
  // regir y la propia respuesta de este PUT devolvería el viejo.
  billing.invalidateSettings()
  await audit.record(req, { action: 'billing.settings.update', targetType: 'billing', details: req.body })
  return ok(res, serializeSettings(await billing.getSettings()))
}))

// --- Cobro manual (soporte) ------------------------------------------------

router.post('/run-cycle', authorize('billing.manage'), asyncHandler(async (req, res) => {
  const result = await billing.chargeCycle()
  // Igual que el ciclo automatico: apagar los dominios de lo que se suspendio,
  // por el mismo camino que la suspension manual, y recien despues marcar el
  // estado (ver el comentario en server.js).
  for (const vm of result.suspended) {
    try {
      await libvirtDomain.stopForSuspension(vm.name)
      await db('vms').where({ id: vm.id }).update({
        last_known_state: 'shut off', state_synced_at: db.fn.now(), updated_at: db.fn.now()
      })
    } catch { /* la marca de suspension ya quedo; el proximo ciclo reintenta */ }
  }

  // Y la VPN, con el mismo orden y los mismos reconciliadores que el ciclo
  // automatico: si este endpoint hiciera menos que aquel, "correr el ciclo a
  // mano" dejaria el host en un estado distinto del que deja el ciclo solo, que
  // es la peor propiedad posible para una herramienta de soporte.
  const vpn = await vpnEligibility.reconciliarSuspensiones()
  if (result.suspendedNetworks.length || vpn.suspendidas.length || vpn.reanudadas.length) {
    await wgEngine.syncAllPeers().catch((err) => console.error(`[vpn] reconcile de peers: ${err.message}`))
    await networkEngine.syncAllRules().catch((err) => console.error(`[vpn] reconcile de firewall: ${err.message}`))
  }

  const redesSuspendidas = [...result.suspendedNetworks.map((r) => r.name), ...vpn.suspendidas.map((r) => r.name)]

  await audit.record(req, {
    action: 'billing.cycle.manual',
    targetType: 'billing',
    details: {
      charges: result.charges.length,
      suspended: result.suspended.length,
      suspended_networks: redesSuspendidas.length,
      // Las que ya estaban abajo y solo cambiaron de motivo. Van aparte de
      // `suspended_networks` porque no son una baja nueva, y van igual porque
      // este endpoint tiene que reportar TODO lo que hizo: sin esto, correr el
      // ciclo a mano informa menos de lo que cambio.
      relabeled_networks: vpn.reetiquetadas.length,
      resumed_networks: vpn.reanudadas.length
    }
  })
  return ok(res, {
    charged_vms: result.charges.length,
    total: result.charges.reduce((a, c) => a + c.amount, 0),
    suspended: result.suspended.map((v) => v.name),
    suspended_networks: redesSuspendidas,
    resumed_networks: vpn.reanudadas.map((r) => r.name)
  })
}))

module.exports = router
// Pura: se exporta al lado del router para poder testear la regla sin levantar
// Express ni la base, igual que `esUrlDeImagen` en `routes/settings.js`.
module.exports.debeSalirDeTrial = debeSalirDeTrial
