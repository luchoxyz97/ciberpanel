'use strict'

const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const audit = require('../middleware/audit')
const billing = require('../services/billing')
const networkEngine = require('../services/networkEngine')
const trialAccounts = require('../services/trialAccounts')
const networkSettings = require('../services/networkSettings')
const vmProvisioning = require('../services/vmProvisioning')
const { validate } = require('../middleware/validate')
const { authenticate, authorize, hasPermission } = require('../middleware/auth')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')
const { HORAS_MES } = require('../utils/schemas')

/**
 * Operaciones de red que no cuelgan de una VM particular. `resync` es
 * soporte/debug (fuerza reconciliar el ruleset contra la base). `cutover` es
 * la operacion critica de una sola vez que pasa de "hoy sin filtro entrante"
 * a deny-by-default -exclusiva de superadmin, auditada, con su propio
 * runbook (docs/runbook-network.md). Ninguna corre sola: alguien tiene que
 * invocarla explicitamente.
 */

const router = express.Router()
router.use(authenticate)


/**
 * Lo que el asistente de alta necesita saber de la red, y NADA MAS.
 *
 * No es un `GET /network/bridges` recortado: es otro recurso. Al usuario no le
 * interesa que bridges hay -- ni tiene por que saber que existe un `vmlan` --,
 * le interesa si puede pedir una IP publica y cuanto le va a costar. Devolviendo
 * solo eso, la topologia (subredes, gateways, la IP de salida compartida) no
 * sale del backend en ningun momento, y no hace falta darle a un usuario comun
 * `network.bridges.read`, que es un permiso de infraestructura y ademas habilita
 * `GET /network/bridges/:id`.
 *
 * Se autoriza con `vms.create`, que el rol Usuario ya tiene: si podes crear una
 * VM, podes saber que opciones de red tiene esa VM.
 */
router.get('/options', authorize('vms.create'), asyncHandler(async (req, res) => {
  const [dedicated, nat] = await Promise.all([
    db('network_bridges').where({ mode: 'dedicated_ip', enabled: true }).first(),
    db('network_bridges').where({ mode: 'nat_shared', enabled: true }).first()
  ])
  const [{ free }] = await db('ip_pool').where({ status: 'free' }).count({ free: 'id' })
  const settings = await billing.getSettings()
  const pricePerHour = Number(settings.price_per_public_ip_hour)
  const esTrial = await trialAccounts.esTrial(req.user.id)

  // POR QUE no se puede pedir una publica, cuando no se puede. El booleano solo
  // no alcanza desde que hay mas de un motivo: "no hay IPs libres" y "tu cuenta
  // todavia no compro creditos" se arreglan de formas completamente distintas, y
  // mostrar el mensaje equivocado manda al usuario a esperar a que se libere una
  // direccion cuando en realidad le falta pagar.
  //
  // El orden importa: el trial va PRIMERO porque es la condicion del usuario y
  // tiene una accion clara de su lado. Decirle que no quedan IPs a alguien que
  // igual no podria pedirla seria mandarlo a esperar algo que no lo desbloquea.
  // `disabled` va PRIMERO y le gana a todo: es el unico motivo que no depende ni
  // de la cuenta ni de cuantas direcciones quedan. Con la oferta apagada da igual
  // que el pool este lleno y que la cuenta haya pagado -- no hay IP para nadie--,
  // y decir cualquier otra cosa manda al usuario a resolver algo que no lo
  // destraba.
  const ofrece = (await networkSettings.getSettings()).dedicated_ip_enabled
  const reason = !ofrece
    ? 'disabled'
    : !dedicated
      ? 'no_bridge'
      : esTrial
        ? 'trial'
        : Number(free) === 0 ? 'no_ips' : null

  return ok(res, {
    public_ip: {
      // El asistente tiene que poder DESHABILITAR el check y explicar por que,
      // en vez de dejar completar todo el formulario para fallar con un 409 al
      // confirmar, que es lo que pasaba antes.
      //
      // Se calcula para QUIEN PREGUNTA. Un administrador que da de alta una VM
      // para otra persona ve sus propias condiciones, asi que el check le va a
      // aparecer habilitado aunque el dueño sea una cuenta de prueba: ahi decide
      // `vmProvisioning.createVm`, que pregunta por el dueño y devuelve el motivo.
      // Es una pantalla que solo ven administradores y el rechazo lo explica.
      available: !reason,
      reason,
      // Precio BASE. Un plan puede pisarlo con el suyo: el desglose fino sale de
      // `effective_public_ip_price_per_hour` de cada plan (ver routes/plans.js).
      price_per_hour: pricePerHour,
      price_per_month: pricePerHour * HORAS_MES,
      // Cuantas quedan es informacion de capacidad: se le da a quien administra
      // el pool. Al usuario le alcanza con el booleano de arriba.
      free_ips: hasPermission(req.user, 'ippool.read') ? Number(free) : undefined
    },
    private: { available: Boolean(nat) }
  })
}))

router.post('/resync', authorize('network.resync'), asyncHandler(async (req, res) => {
  await networkEngine.syncAllRules()
  await audit.record(req, { action: 'network.resync', targetType: 'network' })
  return ok(res, { synced: true })
}))

router.post('/cutover', authorize('network.cutover'), asyncHandler(async (req, res) => {
  const settings = await db('network_settings').where({ id: 1 }).first()
  if (settings && settings.cutover_active) {
    throw ApiError.conflict('El cutover a deny-by-default ya esta activo')
  }

  await db('network_settings').where({ id: 1 }).update({ cutover_active: true, cutover_at: db.fn.now(), updated_at: db.fn.now() })
  await networkEngine.syncAllRules()

  await audit.record(req, { action: 'network.cutover', targetType: 'network', details: { note: 'deny-by-default activado; ip filter FORWARD sigue en accept, cambiarla a mano segun el runbook' } })
  return ok(res, { cutover_active: true })
}))

/* --- Oferta de IP publica dedicada ----------------------------------------
 *
 * El interruptor y la migracion son DOS operaciones, no una. Apagar la oferta
 * es instantaneo y reversible; mover las VMs que ya tienen IP le cambia la
 * direccion a clientes reales y no se deshace (la IP vuelve al pool y puede
 * tomarla otro). Fusionarlas en un solo PUT haria que un fallo a mitad de lote
 * dejara la mitad migrada y el flag en un estado que nadie eligio.
 */

const dedicatedIpSchema = z.object({ enabled: z.boolean() })

/** Filas de VMs con IP publica, con lo que hace falta para decidir y para mostrar. */
async function vmsConPublica () {
  return db('vms')
    .join('users', 'users.id', 'vms.owner_user_id')
    .join('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .whereNotNull('vms.ip_pool_id')
    .select(
      'vms.id as vm_id', 'vms.name as vm_name', 'vms.owner_user_id', 'vms.hourly_rate',
      'vms.last_known_state', 'users.email as owner_email',
      'ip_pool.ip_address', 'network_bridges.mode as bridge_mode'
    )
    .orderBy('vms.id')
}

router.get('/dedicated-ip', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const settings = await networkSettings.getSettings()
  const filas = await vmsConPublica()
  return ok(res, {
    dedicated_ip_enabled: Boolean(settings.dedicated_ip_enabled),
    dedicated_ip_disabled_at: settings.dedicated_ip_disabled_at,
    assigned_public_ips: filas.length,
    legacy_dedicated_ip_vms: filas.filter((f) => f.bridge_mode === 'dedicated_ip').length
  })
}))

router.put('/dedicated-ip', authorize('network.public_ip.manage'), validate(dedicatedIpSchema), asyncHandler(async (req, res) => {
  const { enabled } = req.body
  await db('network_settings').where({ id: 1 }).update({
    dedicated_ip_enabled: enabled,
    // Se sella al apagar y se limpia al encender, igual que `cutover_at`: la
    // pantalla necesita poder decir DESDE CUANDO esta cortado.
    dedicated_ip_disabled_at: enabled ? null : db.fn.now(),
    updated_at: db.fn.now()
  })
  // Sin esto el corte tardaria hasta un minuto en verse (TTL del cache), y el
  // operador que lo apaga porque se quedo sin IPs no tiene un minuto.
  networkSettings.invalidateSettings()

  await audit.record(req, { action: 'network.public_ip.toggle', targetType: 'network', details: { enabled } })
  return ok(res, await networkSettings.getSettings())
}))

router.get('/dedicated-ip/migration-preview', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const filas = await vmsConPublica()
  const elegibles = filas.filter((f) => f.bridge_mode !== 'dedicated_ip')
  const bloqueadas = filas.filter((f) => f.bridge_mode === 'dedicated_ip')

  return ok(res, {
    eligible: elegibles,
    legacy_blocked: bloqueadas,
    summary: {
      vms: elegibles.length,
      // Cuantas PERSONAS se enteran del cambio, que es el numero que importa
      // antes de apretar: dos VMs de un mismo cliente son un solo aviso.
      clients: new Set(elegibles.map((f) => f.owner_user_id)).size,
      legacy_vms: bloqueadas.length
    }
  })
}))

router.post('/dedicated-ip/migrate', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const candidatas = await db('vms').whereNotNull('ip_pool_id').orderBy('id').select('id')

  const resultados = []
  for (const { id } of candidatas) {
    try {
      resultados.push(await vmProvisioning.migrateVmOffDedicatedIp(id))
    } catch (err) {
      // Una VM que revienta no aborta el lote: se anota y se sigue. Perder las
      // 39 restantes por la numero 7 seria dejar el trabajo a medio hacer y sin
      // forma de saber donde quedo.
      resultados.push({ vmId: id, skipped: 'error', error: err.message })
    }
  }

  // Un solo ruleset al final y no uno por VM: regenerarlo entero es instantaneo
  // (ver networkEngine) y hacerlo N veces solo multiplica el trabajo. Si falla,
  // se loguea y no se aborta la respuesta: la base ya es la verdad y un
  // `POST /network/resync` reconcilia despues.
  await networkEngine.syncAllRules().catch((err) => {
    console.error(`[network] no se pudo reconciliar el ruleset tras migrar a NAT: ${err.message}`)
  })

  const migradas = resultados.filter((r) => r && r.migrated)
  const salteadas = resultados.filter((r) => r && r.skipped)

  await audit.record(req, {
    action: 'network.public_ip.migrate',
    targetType: 'network',
    details: {
      migrated: migradas.map((m) => ({ vmId: m.vmId, name: m.name, freedIp: m.freedIp })),
      skipped: salteadas.map((s) => ({ vmId: s.vmId, name: s.name, reason: s.skipped }))
    }
  })

  return ok(res, { migrated: migradas, skipped: salteadas })
}))

module.exports = router
