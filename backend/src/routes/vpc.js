'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const audit = require('../middleware/audit')
const networkEngine = require('../services/networkEngine')
const vpcNetworks = require('../services/vpcNetworks')
const { authenticate, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler } = require('../utils/http')
const { nonEmptyPatch } = require('../utils/schemas')

/**
 * Redes internas: que maquinas de un mismo dueno se ven entre si.
 *
 * ---------------------------------------------------------------------------
 * QUE ES Y QUE NO ES
 * ---------------------------------------------------------------------------
 *
 * NO es una red nueva. No reparte direcciones, no reserva un bloque, no crea un
 * bridge ni una interfaz. Todas las maquinas siguen donde estaban, cada una con
 * su `/32`, y todo su trafico sigue subiendo al host. Lo unico que decide una
 * red interna es que `/32` entra en el set `origenes_vm<N>` de quien -- o sea,
 * quien puede iniciar una conexion contra quien.
 *
 * Por eso es GRATIS y no toca `billing`: no agrupa ningun recurso escaso.
 *
 * NO es una VPN, aunque se le parezca en la forma. La VPN deja entrar a una
 * PERSONA desde afuera; esto deja que dos MAQUINAS del panel se hablen entre
 * ellas. Un cliente puede necesitar las dos cosas, o una sola.
 *
 * ---------------------------------------------------------------------------
 * EL DEFAULT ES QUE NADIE SE VE
 * ---------------------------------------------------------------------------
 *
 * Una VM nace aislada, incluso de las otras del mismo dueno. Antes no era asi
 * -- ser del mismo dueno alcanzaba, y se veian todas con todas en todos los
 * puertos-- y el cambio es a proposito: haber nacido en la misma cuenta no es un
 * motivo para que una base de datos acepte conexiones de un servidor web.
 *
 * La unidad de permiso es LA RED: se eligen las maquinas una vez y todas las de
 * la lista se alcanzan entre si. No hay lista de puertos, por el mismo motivo
 * que en la VPN -- dos listas para expresar un permiso es pedir que se
 * desincronicen (ver el comentario de `nftGenerator`).
 */

const router = express.Router()
router.use(authenticate)

const VER = ['vpc.read.own', 'vpc.read.all']
const ADMINISTRAR = ['vpc.manage.own', 'vpc.manage.all']

const vmIds = z.array(z.number().int().positive()).max(200)

const networkSchema = z.object({
  name: z.string().trim().min(1).max(64),
  // Opcional: una red puede nacer vacia y elegir las maquinas despues. Vacia no
  // habilita nada, que es el default correcto.
  vm_ids: vmIds.optional()
})

const networkPatchSchema = nonEmptyPatch(z.object({
  name: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().optional(),
  vm_ids: vmIds.optional()
}))

/** Exige el permiso `.all`, o el `.own` sobre un recurso propio. */
function assertAccess (user, ownerUserId, ownPerm, allPerm) {
  if (hasPermission(user, allPerm)) return
  if (hasPermission(user, ownPerm) && ownerUserId === user.id) return
  throw ApiError.forbidden(`Se requiere el permiso "${allPerm}", o "${ownPerm}" sobre una red propia`)
}

async function loadNetwork (id) {
  const row = await db('vpc_networks').where({ id }).first()
  if (!row) throw ApiError.notFound(`No existe la red interna ${id}`)
  return row
}

const vmsDeLaRed = vpcNetworks.vmsDeLaRed

/**
 * Reemplaza la lista de maquinas de una red.
 *
 * **La validacion de propiedad es lo unico que sostiene el aislamiento en esta
 * capa.** Sin ella, cualquiera podria meter la VM de otro usuario en su propia
 * red y alcanzarla: el firewall obedeceria, porque su trabajo es traducir esta
 * tabla a reglas, no auditarla. (El generador tiene una segunda comprobacion del
 * dueno, pero es una red de contencion, no la puerta.)
 *
 * Se compara contra el dueno de LA RED y no contra `req.user`, porque un
 * administrador con `vpc.manage.all` edita redes ajenas: lo que tiene que valer
 * es que la VM y la red sean del mismo usuario, no de quien esta operando.
 */
async function setVmsDeLaRed (network, vmIdsPedidas, trx) {
  const unicos = [...new Set(vmIdsPedidas)]

  if (unicos.length) {
    // Ademas de ser del dueño, la VM tiene que TENER red privada. Una maquina
    // legacy -- con la publica configurada adentro del huesped-- no puede ser
    // miembro: su direccion es publica, y meterla en el set de una VM NAT haria
    // que la respuesta se marcara para el tunel y saliera del host. Rechazarlo
    // aca, donde se puede explicar, es mejor que un acceso que anda o no segun
    // por donde entre el paquete.
    const propias = await trx('vms')
      .whereIn('id', unicos)
      .andWhere('owner_user_id', network.owner_user_id)
      .whereNotNull('private_ip')
      .pluck('id')

    const ajenas = unicos.filter(id => !propias.includes(id))
    if (ajenas.length) {
      // Un solo mensaje para los tres casos -- no existe, no es del dueño, no
      // tiene red privada-- a proposito: distinguirlos convierte este endpoint
      // en una forma de averiguar que IDs de VM existen y de quien son.
      throw ApiError.badRequest(
        `Estas maquinas no existen, no pertenecen al dueno de la red o no tienen red privada: ${ajenas.join(', ')}`
      )
    }
  }

  await trx('vpc_network_vms').where({ vpc_network_id: network.id }).del()
  if (unicos.length) {
    await trx('vpc_network_vms').insert(unicos.map(vmId => ({ vpc_network_id: network.id, vm_id: vmId })))
  }
}

// --- Redes -------------------------------------------------------------------

router.get('/networks', authorizeAny(...VER), asyncHandler(async (req, res) => {
  // El conteo va por subconsulta y no por `leftJoin` + `count`: con un join, una
  // red con 3 maquinas devuelve 3 filas y el `select` de la red se repite.
  const query = db('vpc_networks')
    .select('vpc_networks.*')
    .select({
      vm_count: db('vpc_network_vms').whereRaw('vpc_network_vms.vpc_network_id = vpc_networks.id').count()
    })
    .orderBy('vpc_networks.id')

  if (!hasPermission(req.user, 'vpc.read.all')) query.where('vpc_networks.owner_user_id', req.user.id)

  // `?vm_id=` contesta "¿a que redes pertenece ESTA maquina?", que es lo que
  // muestra el detalle de una VM. Va como filtro del listado y no como endpoint
  // aparte porque devuelve exactamente lo mismo, recortado -- y sobre todo
  // porque hereda el gate de propiedad de arriba: preguntar por una VM ajena
  // devuelve vacio, no las redes de su dueño.
  const vmId = Number(req.query.vm_id)
  if (Number.isInteger(vmId) && vmId > 0) {
    query.whereExists((s) => s.select(1).from('vpc_network_vms')
      .whereRaw('vpc_network_vms.vpc_network_id = vpc_networks.id')
      .where('vpc_network_vms.vm_id', vmId))
  }

  const rows = await query
  return ok(res, rows.map(r => ({
    ...r,
    enabled: Boolean(r.enabled),
    vm_count: Number(r.vm_count)
  })))
}))

router.post('/networks', authorizeAny(...ADMINISTRAR), validate(networkSchema), asyncHandler(async (req, res) => {
  const ownerUserId = req.user.id
  const dup = await db('vpc_networks').where({ owner_user_id: ownerUserId, name: req.body.name }).first()
  if (dup) throw ApiError.conflict(`Ya tenes una red interna llamada "${req.body.name}"`)

  let id
  await db.transaction(async (trx) => {
    ;[id] = await trx('vpc_networks').insert({ owner_user_id: ownerUserId, name: req.body.name })
    if (req.body.vm_ids) await setVmsDeLaRed({ id, owner_user_id: ownerUserId }, req.body.vm_ids, trx)
  })

  // Solo hay que ABRIR: una red recien creada nunca revoca nada, asi que no hace
  // falta cortar ningun flujo vivo.
  await networkEngine.syncAllRules()

  await audit.record(req, {
    action: 'vpc.network.create',
    targetType: 'vpc_network',
    targetId: id,
    details: { name: req.body.name, vm_ids: req.body.vm_ids || [] }
  })

  const network = await loadNetwork(id)
  return created(res, { ...network, enabled: Boolean(network.enabled), vms: await vmsDeLaRed(id) })
}))

router.get('/networks/:id', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const network = await loadNetwork(id)
  assertAccess(req.user, network.owner_user_id, 'vpc.read.own', 'vpc.read.all')

  return ok(res, {
    ...network,
    enabled: Boolean(network.enabled),
    vms: await vmsDeLaRed(id)
  })
}))

router.patch('/networks/:id', authorizeAny(...ADMINISTRAR), validate(networkPatchSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const network = await loadNetwork(id)
  assertAccess(req.user, network.owner_user_id, 'vpc.manage.own', 'vpc.manage.all')

  if (req.body.name && req.body.name !== network.name) {
    const dup = await db('vpc_networks')
      .where({ owner_user_id: network.owner_user_id, name: req.body.name }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya existe una red interna llamada "${req.body.name}"`)
  }

  const { vm_ids: vmIdsPedidas, ...columnas } = req.body

  // Con que maquinas arranca, para saber despues a cuales se les quito el acceso.
  const vmsAntes = await vmsDeLaRed(id)

  await db.transaction(async (trx) => {
    if (Object.keys(columnas).length) {
      await trx('vpc_networks').where({ id }).update({ ...columnas, updated_at: trx.fn.now() })
    }
    if (vmIdsPedidas) await setVmsDeLaRed(network, vmIdsPedidas, trx)
  })

  await networkEngine.syncAllRules()

  // Rehacer los sets solo decide sobre conexiones NUEVAS: lo que ya estaba
  // abierto lo sigue dejando pasar `ct state established`, asi que un SSH en
  // curso sobreviviria al cambio y el permiso "pareceria" no haberse aplicado.
  //
  // Deshabilitar la red cuenta como sacarle TODAS las maquinas. Y el corte pasa
  // por el servicio, que descarta los pares que siguen unidos por OTRA red del
  // mismo dueño: separar dos maquinas en una red no debe tirar la sesion que
  // otra red suya sigue autorizando.
  const habilitada = columnas.enabled ?? Boolean(network.enabled)
  const quedan = new Set((await vmsDeLaRed(id)).map(v => v.id))
  const afectadas = habilitada ? vmsAntes.filter(v => !quedan.has(v.id)) : vmsAntes
  if (afectadas.length) {
    // Los pares a cortar son los que unian a una revocada con CUALQUIERA de las
    // que estaban antes -- no solo entre revocadas.
    await vpcNetworks.cortarLoQueDejoDeEstarHabilitado(
      network.owner_user_id,
      [...new Set([...afectadas, ...vmsAntes].map(v => v.private_ip))]
    )
  }

  await audit.record(req, { action: 'vpc.network.update', targetType: 'vpc_network', targetId: id, details: req.body })

  const actual = await loadNetwork(id)
  return ok(res, { ...actual, enabled: Boolean(actual.enabled), vms: await vmsDeLaRed(id) })
}))

router.delete('/networks/:id', authorizeAny(...ADMINISTRAR), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const network = await loadNetwork(id)
  assertAccess(req.user, network.owner_user_id, 'vpc.manage.own', 'vpc.manage.all')

  // Todo el desarme -- leer los miembros antes de que el CASCADE se los lleve,
  // reconciliar el firewall y cortar los flujos vivos-- vive en el servicio,
  // porque el barrido de VMs de prueba y el script de limpieza hacen lo mismo.
  const { vms } = await vpcNetworks.eliminarRed(network)

  await audit.record(req, {
    action: 'vpc.network.delete',
    targetType: 'vpc_network',
    targetId: id,
    details: { name: network.name, vms }
  })
  return noContent(res)
}))

module.exports = router
