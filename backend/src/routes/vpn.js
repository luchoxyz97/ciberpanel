'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const audit = require('../middleware/audit')
const wgKeys = require('../services/wgKeys')
const wgEngine = require('../services/wgEngine')
const wgConfig = require('../services/wgConfig')
const secretBox = require('../services/secretBox')
const billing = require('../services/billing')
const vpnAllocator = require('../services/vpnAllocator')
const vpnEligibility = require('../services/vpnEligibility')
const networkEngine = require('../services/networkEngine')
const { authenticate, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler } = require('../utils/http')
const { nonEmptyPatch } = require('../utils/schemas')

/**
 * Redes VPN de acceso y sus integrantes.
 *
 * Un integrante NO es una cuenta del panel: es una etiqueta con un par de
 * claves. El dueno de la red carga un nombre y el panel hace todo lo demas --
 * sortea las claves, saca una direccion del bloque de la red, la carga en el
 * kernel y devuelve el `.conf` listo para bajar o escanear.
 *
 * La unidad de permiso es la RED: se elige a que maquinas llega y todos sus
 * integrantes heredan ese alcance. El alcance real lo aplica nftables
 * (`nftGenerator`), que arma un set de origenes por VM a partir de
 * `vpn_network_vms`; aca se decide quien puede administrar que, y se valida que
 * las maquinas elegidas sean del dueno de la red.
 */

const router = express.Router()
router.use(authenticate)

const VER = ['vpn.read.own', 'vpn.read.all']
const ADMINISTRAR = ['vpn.manage.own', 'vpn.manage.all']

const vmIds = z.array(z.number().int().positive()).max(200)

const networkSchema = z.object({
  name: z.string().trim().min(1).max(64),
  // Opcional: una red puede nacer vacia y elegir las maquinas despues. Vacia no
  // alcanza nada, que es el default correcto -- una red recien creada no deberia
  // abrir acceso a nada hasta que alguien lo diga.
  vm_ids: vmIds.optional()
})

const networkPatchSchema = nonEmptyPatch(z.object({
  name: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().optional(),
  vm_ids: vmIds.optional()
}))

const peerSchema = z.object({
  label: z.string().trim().min(1).max(128)
})

const peerPatchSchema = nonEmptyPatch(z.object({
  label: z.string().trim().min(1).max(128).optional(),
  enabled: z.boolean().optional()
}))

/** Exige el permiso `.all`, o el `.own` sobre un recurso propio. */
function assertAccess (user, ownerUserId, ownPerm, allPerm) {
  if (hasPermission(user, allPerm)) return
  if (hasPermission(user, ownPerm) && ownerUserId === user.id) return
  throw ApiError.forbidden(`Se requiere el permiso "${allPerm}", o "${ownPerm}" sobre una red propia`)
}

async function loadNetwork (id) {
  const row = await db('vpn_networks').where({ id }).first()
  if (!row) throw ApiError.notFound(`No existe la red VPN ${id}`)
  return row
}

/** Las VMs que una red tiene autorizadas, con lo justo para mostrarlas. */
async function vmsDeLaRed (vpnNetworkId) {
  return db('vpn_network_vms')
    .join('vms', 'vms.id', 'vpn_network_vms.vm_id')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .where('vpn_network_vms.vpn_network_id', vpnNetworkId)
    .select('vms.id', 'vms.name', 'vms.private_ip', 'ip_pool.ip_address')
    .orderBy('vms.name')
}

/**
 * Reemplaza la lista de VMs autorizadas de una red.
 *
 * **La validacion de propiedad es lo unico que sostiene el aislamiento en esta
 * capa.** Sin ella, cualquiera podria autorizar la VM de otro usuario en su
 * propia red y alcanzarla por el tunel: el firewall obedeceria, porque su
 * trabajo es traducir esta tabla a reglas, no auditarla.
 *
 * Se compara contra el dueno de LA RED y no contra `req.user`, porque un
 * administrador con `vpn.manage.all` edita redes ajenas: lo que tiene que valer
 * es que la VM y la red sean del mismo usuario, no de quien esta operando.
 */
async function setVmsDeLaRed (network, vmIds, trx) {
  const unicos = [...new Set(vmIds)]

  if (unicos.length) {
    // Ademas de ser del dueño, la VM tiene que TENER red privada.
    //
    // Sin esta condicion se podia asociar una VM `dedicated_ip`, que no tiene
    // `private_ip`, y el problema aparecia mucho mas lejos y sin sintoma:
    // `wgConfig.allowedIpsFor` arma el AllowedIPs con `private_ip || ip_address`
    // y descarta lo vacio con un `.filter(Boolean)`, asi que la VM DESAPARECIA
    // del `.conf` del cliente sin que nada avisara -- y si no quedaba ninguna,
    // el archivo salia con el placeholder `0.0.0.0/32` y el tunel no llegaba a
    // ningun lado. Mejor rechazarlo acá, donde se puede explicar.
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

  await trx('vpn_network_vms').where({ vpn_network_id: network.id }).del()
  if (unicos.length) {
    await trx('vpn_network_vms').insert(unicos.map(vmId => ({ vpn_network_id: network.id, vm_id: vmId })))
  }
}

async function loadPeer (id) {
  const row = await db('vpn_peers')
    .join('vpn_networks', 'vpn_networks.id', 'vpn_peers.vpn_network_id')
    .where('vpn_peers.id', id)
    .select('vpn_peers.*', 'vpn_networks.owner_user_id', 'vpn_networks.name as network_name',
      'vpn_networks.interface', 'vpn_networks.enabled as network_enabled')
    .first()
  if (!row) throw ApiError.notFound(`No existe el integrante ${id}`)
  return row
}

/**
 * El estado vivo del kernel, indexado por clave publica. Devuelve un Map vacio
 * -- y no un error -- si la interfaz todavia no existe: el panel tiene que poder
 * listar y administrar una VPN antes de que el operador levante `wg2`, avisando
 * en vez de romperse.
 */
async function estadoVivo (iface) {
  try {
    const peers = await wgEngine.listPeers(iface)
    return new Map(peers.map(p => [p.publicKey, p]))
  } catch {
    return new Map()
  }
}

function shapePeer (peer, vivo) {
  const estado = vivo.get(peer.public_key)
  return {
    id: peer.id,
    vpn_network_id: peer.vpn_network_id,
    label: peer.label,
    address: peer.address,
    public_key: peer.public_key,
    enabled: Boolean(peer.enabled),
    // Epoch UNIX del kernel, en segundos. Se manda crudo a proposito: la unica
    // resta segura es contra un reloj comparable, y quien la hace es el
    // navegador. Restar `Date.now()` contra un TIMESTAMP de MariaDB da tres
    // horas de mas en este host y no falla, solo miente.
    last_handshake: estado ? estado.lastHandshake : null,
    endpoint: estado ? estado.endpoint : null,
    rx_bytes: estado ? estado.rxBytes : 0,
    tx_bytes: estado ? estado.txBytes : 0,
    // `true` solo si el kernel lo tiene cargado AHORA. Un peer habilitado en la
    // base pero ausente del kernel es un sintoma (interfaz caida, sync que no
    // corrio), y esconderlo detras de `enabled` lo volveria invisible.
    in_kernel: Boolean(estado),
    created_at: peer.created_at
  }
}

// --- Redes -------------------------------------------------------------------

router.get('/networks', authorizeAny(...VER), asyncHandler(async (req, res) => {
  // Los dos conteos van por subconsulta y no por `leftJoin` + `count`: dos joins
  // a la vez multiplican las filas entre si y cada total sale inflado por el
  // cardinal del otro (5 integrantes x 3 maquinas = 15 de cada uno).
  const query = db('vpn_networks')
    .select('vpn_networks.*')
    .select({
      peer_count: db('vpn_peers').whereRaw('vpn_peers.vpn_network_id = vpn_networks.id').count(),
      vm_count: db('vpn_network_vms').whereRaw('vpn_network_vms.vpn_network_id = vpn_networks.id').count()
    })
    .orderBy('vpn_networks.id')

  if (!hasPermission(req.user, 'vpn.read.all')) query.where('vpn_networks.owner_user_id', req.user.id)

  const rows = await query
  return ok(res, rows.map(r => ({
    ...r,
    enabled: Boolean(r.enabled),
    admin_suspended: Boolean(r.admin_suspended),
    billing_exempt: Boolean(r.billing_exempt),
    hourly_rate: Number(r.hourly_rate),
    peer_count: Number(r.peer_count),
    vm_count: Number(r.vm_count),
    // Del bloque de LA red y no del prefijo de la configuracion: desde que el
    // prefijo se puede cambiar, conviven redes de tamaños distintos y el global
    // le mentiria a las viejas.
    capacity: vpnAllocator.capacityForNetwork(r.subnet_cidr)
  })))
}))

router.post('/networks', authorizeAny(...ADMINISTRAR), validate(networkSchema), asyncHandler(async (req, res) => {
  // Se verifica ANTES de reservar la subred: sin la clave de cifrado no se va a
  // poder crear ni un integrante, y una red vacia que no admite integrantes es
  // peor que un error claro al principio.
  if (!secretBox.isConfigured()) {
    throw ApiError.badRequest(
      'Falta configurar VPN_KEY_SECRET en el backend: sin esa clave no se pueden guardar ' +
      'las credenciales de los integrantes. Generar con `openssl rand -base64 32`.'
    )
  }

  const ownerUserId = req.user.id
  const dup = await db('vpn_networks').where({ owner_user_id: ownerUserId, name: req.body.name }).first()
  if (dup) throw ApiError.conflict(`Ya tenes una red VPN llamada "${req.body.name}"`)

  // Una VPN sin maquinas privadas a las que llegar no tiene para que existir: el
  // tunel entrega acceso a la red interna, y si no hay nada adentro lo unico que
  // hace es reservar un bloque del rango y escribir peers en el kernel del host.
  // Se comprueba ANTES de cobrar y de reservar nada.
  await vpnEligibility.assertPuedeTenerVpn(ownerUserId)

  const settings = await billing.getSettings()
  const hourlyRate = billing.vpnNetworkRate(settings)
  await billing.assertCanAfford(ownerUserId, hourlyRate)

  let id
  await db.transaction(async (trx) => {
    const subnet = await vpnAllocator.allocateNetworkSubnet(trx)
    ;[id] = await trx('vpn_networks').insert({
      owner_user_id: ownerUserId,
      name: req.body.name,
      subnet_cidr: subnet,
      interface: config.network.vpn.interface,
      // La tarifa se congela acá, igual que en `vms.hourly_rate`: cambiar el
      // precio no reescribe lo que pagan las redes que ya existen. El reloj
      // arranca ahora, no en NULL, o el primer ciclo no sabria desde cuando
      // cobrar.
      hourly_rate: hourlyRate,
      billed_until: trx.fn.now()
    })
    if (req.body.vm_ids) {
      await setVmsDeLaRed({ id, owner_user_id: ownerUserId }, req.body.vm_ids, trx)
    }
  })

  // La red todavia no tiene integrantes, asi que no hay nada que cargar en el
  // kernel; lo que si cambia es el firewall: su subred pasa a ser un origen
  // habilitado para las VMs que haya elegido.
  await networkEngine.syncAllRules()

  await audit.record(req, { action: 'vpn.network.create', targetType: 'vpn_network', targetId: id, details: { name: req.body.name, vm_ids: req.body.vm_ids || [] } })
  return created(res, { ...await loadNetwork(id), vms: await vmsDeLaRed(id) })
}))

router.get('/networks/:id', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const network = await loadNetwork(Number(req.params.id))
  assertAccess(req.user, network.owner_user_id, 'vpn.read.own', 'vpn.read.all')
  return ok(res, {
    ...network,
    enabled: Boolean(network.enabled),
    admin_suspended: Boolean(network.admin_suspended),
    billing_exempt: Boolean(network.billing_exempt),
    hourly_rate: Number(network.hourly_rate),
    capacity: vpnAllocator.capacityForNetwork(network.subnet_cidr),
    vms: await vmsDeLaRed(network.id)
  })
}))

router.patch('/networks/:id', authorizeAny(...ADMINISTRAR), validate(networkPatchSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const network = await loadNetwork(id)
  assertAccess(req.user, network.owner_user_id, 'vpn.manage.own', 'vpn.manage.all')

  if (req.body.name && req.body.name !== network.name) {
    const dup = await db('vpn_networks')
      .where({ owner_user_id: network.owner_user_id, name: req.body.name }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya existe una red VPN llamada "${req.body.name}"`)
  }

  const { vm_ids: vmIdsPedidas, ...columnas } = req.body

  // Con que maquinas arranca, para saber despues a cuales se les quito el acceso.
  const vmsAntes = await vmsDeLaRed(id)

  await db.transaction(async (trx) => {
    if (Object.keys(columnas).length) {
      await trx('vpn_networks').where({ id }).update({ ...columnas, updated_at: trx.fn.now() })
    }
    if (vmIdsPedidas) await setVmsDeLaRed(network, vmIdsPedidas, trx)
  })

  // Deshabilitar una red, o sacarle una maquina, tiene que cortar el acceso YA y
  // no en el proximo reconcile: `syncAllPeers` saca del kernel a los integrantes
  // de una red deshabilitada, y `syncAllRules` rehace los sets de origenes.
  await wgEngine.syncAllPeers(network.interface)
  await networkEngine.syncAllRules()

  // Rehacer los sets no alcanza: solo decide sobre conexiones NUEVAS, asi que un
  // RDP en curso sobrevivia al cambio y el acceso seguia vivo hasta que el
  // integrante se desconectaba. Hay que cortar los flujos ya establecidos.
  //
  // Deshabilitar la red cuenta como quitarle TODAS las maquinas: aunque
  // `syncAllPeers` saque a los integrantes del kernel, no depender de eso deja
  // una sola regla -- si la red no autoriza la maquina, no hay flujo vivo.
  const quedan = new Set((await vmsDeLaRed(id)).map(v => v.id))
  const habilitada = columnas.enabled ?? network.enabled
  const revocadas = habilitada ? vmsAntes.filter(v => !quedan.has(v.id)) : vmsAntes
  await networkEngine.cortarAccesoVpn(
    network.subnet_cidr,
    revocadas.flatMap(v => [v.private_ip, v.ip_address])
  )

  await audit.record(req, { action: 'vpn.network.update', targetType: 'vpn_network', targetId: id, details: req.body })
  return ok(res, { ...await loadNetwork(id), vms: await vmsDeLaRed(id) })
}))

router.delete('/networks/:id', authorizeAny(...ADMINISTRAR), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const network = await loadNetwork(id)
  assertAccess(req.user, network.owner_user_id, 'vpn.manage.own', 'vpn.manage.all')

  // Las filas se van por CASCADE, pero el kernel no tiene FKs: hay que sacar los
  // peers a mano. Se leen ANTES de borrar, porque despues ya no estan. Las VMs,
  // por lo mismo: se necesitan para cortar los flujos vivos.
  const claves = await db('vpn_peers').where({ vpn_network_id: id }).pluck('public_key')
  const vms = await vmsDeLaRed(id)
  await db('vpn_networks').where({ id }).del()

  for (const clave of claves) {
    // Uno que falle no debe impedir que se quiten los demas: quedarse a mitad
    // de camino deja peers vivos que ya no figuran en ninguna pantalla.
    await wgEngine.removePeer(clave, network.interface).catch(() => {})
  }
  await networkEngine.syncAllRules()
  // Sacar el peer del kernel ya deja al integrante sin poder mandar nada, asi
  // que esto es redundante hoy. Va igual para que el corte no dependa de por que
  // via se revoco: si un `removePeer` falla, arriba se lo traga un `.catch`.
  await networkEngine.cortarAccesoVpn(network.subnet_cidr, vms.flatMap(v => [v.private_ip, v.ip_address]))

  await audit.record(req, { action: 'vpn.network.delete', targetType: 'vpn_network', targetId: id, details: { name: network.name, peers: claves.length } })
  return noContent(res)
}))

// --- Integrantes -------------------------------------------------------------

router.get('/networks/:id/peers', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const network = await loadNetwork(Number(req.params.id))
  assertAccess(req.user, network.owner_user_id, 'vpn.read.own', 'vpn.read.all')

  const peers = await db('vpn_peers').where({ vpn_network_id: network.id }).orderBy('id')
  const vivo = await estadoVivo(network.interface)

  return ok(res, peers.map(p => shapePeer(p, vivo)), {
    interface_up: await wgEngine.interfaceExists(network.interface),
    // Config del operador y no del panel, pero sin ella NINGUN integrante puede
    // conectarse y el sintoma no apunta a la causa: ver `wgEngine.fwmarkPuesta`.
    fwmark_ok: await wgEngine.fwmarkPuesta(network.interface),
    capacity: vpnAllocator.capacityForNetwork(network.subnet_cidr),
    // El panel necesita saber POR QUE una red no conecta. Sin esto, una red
    // suspendida se ve exactamente igual que una que anda, y el usuario culpa a
    // su cliente de WireGuard.
    service_suspended: Boolean(network.admin_suspended),
    suspend_reason: network.suspend_reason
  })
}))

router.post('/networks/:id/peers', authorizeAny(...ADMINISTRAR), validate(peerSchema), asyncHandler(async (req, res) => {
  const network = await loadNetwork(Number(req.params.id))
  assertAccess(req.user, network.owner_user_id, 'vpn.manage.own', 'vpn.manage.all')

  if (!secretBox.isConfigured()) {
    throw ApiError.badRequest(
      'Falta configurar VPN_KEY_SECRET en el backend: sin esa clave no se puede guardar ' +
      'la credencial del integrante. Generar con `openssl rand -base64 32`.'
    )
  }

  const dup = await db('vpn_peers').where({ vpn_network_id: network.id, label: req.body.label }).first()
  if (dup) throw ApiError.conflict(`La red "${network.name}" ya tiene un integrante llamado "${req.body.label}"`)

  // Se comprueba contra el dueño de la RED y no contra `req.user`: un admin con
  // `vpn.manage.all` administra redes ajenas, y la condicion es del dueño. Es el
  // mismo criterio que ya usa `setVmsDeLaRed` al validar las VMs.
  await vpnEligibility.assertPuedeTenerVpn(network.owner_user_id)

  // Un integrante nuevo sobre una red suspendida no se conectaria -- el
  // reconciliador no lo carga en el kernel-- y el usuario se quedaria mirando un
  // `.conf` que no funciona sin ninguna explicacion.
  if (network.admin_suspended) {
    throw ApiError.conflict(
      `La red "${network.name}" está suspendida (${network.suspend_reason || 'sin motivo registrado'}): ` +
      'no se pueden agregar integrantes hasta que vuelva a habilitarse.'
    )
  }

  const { publicKey, privateKey } = wgKeys.generateKeyPair()

  // ORDEN DELIBERADO: primero la base, despues el kernel.
  //
  // La base es la que puede fallar por concurrencia (el UNIQUE de `address` o de
  // `public_key`), y si falla no debe quedar nada cargado en el kernel. Al
  // reves quedaria un peer con acceso que no figura en ninguna tabla ni en
  // ninguna pantalla -- invisible para el dueno y para el panel.
  let id
  let address
  await db.transaction(async (trx) => {
    address = await vpnAllocator.allocatePeerAddress(network, trx)
    ;[id] = await trx('vpn_peers').insert({
      vpn_network_id: network.id,
      label: req.body.label,
      public_key: publicKey,
      private_key_enc: secretBox.seal(privateKey),
      address
    })
  })

  try {
    await wgEngine.addPeer(publicKey, address, network.interface)
  } catch (err) {
    // El kernel no lo acepto: se revierte la fila para que la base no afirme un
    // acceso que no existe. El .conf tampoco se devuelve -- seria un archivo que
    // no conecta y no dice por que.
    await db('vpn_peers').where({ id }).del()
    throw ApiError.badRequest(
      `No se pudo cargar el integrante en la interfaz ${network.interface}: ${err.message}. ` +
      'Verificar que la interfaz este levantada en el host.'
    )
  }

  await networkEngine.syncAllRules()

  const peer = await db('vpn_peers').where({ id }).first()
  const { text, allowedIps } = await wgConfig.buildClientConfig(peer, network)

  await audit.record(req, { action: 'vpn.peer.create', targetType: 'vpn_peer', targetId: id, details: { label: req.body.label, address, network: network.name } })

  return created(res, {
    ...shapePeer(peer, new Map()),
    config: text,
    config_filename: wgConfig.fileNameFor(network, peer),
    qr: await wgConfig.buildQr(text),
    allowed_ips: allowedIps
  })
}))

router.patch('/peers/:id', authorizeAny(...ADMINISTRAR), validate(peerPatchSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const peer = await loadPeer(id)
  assertAccess(req.user, peer.owner_user_id, 'vpn.manage.own', 'vpn.manage.all')

  if (req.body.label && req.body.label !== peer.label) {
    const dup = await db('vpn_peers')
      .where({ vpn_network_id: peer.vpn_network_id, label: req.body.label }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya hay un integrante llamado "${req.body.label}" en esta red`)
  }

  await db('vpn_peers').where({ id }).update({ ...req.body, updated_at: db.fn.now() })

  // Habilitar o deshabilitar tiene que reflejarse en el kernel de inmediato: es
  // la unica accion de esta pantalla que corta un acceso vivo.
  if (req.body.enabled !== undefined) await wgEngine.syncAllPeers(peer.interface)

  await audit.record(req, { action: 'vpn.peer.update', targetType: 'vpn_peer', targetId: id, details: req.body })

  const actualizado = await db('vpn_peers').where({ id }).first()
  return ok(res, shapePeer(actualizado, await estadoVivo(peer.interface)))
}))

router.delete('/peers/:id', authorizeAny(...ADMINISTRAR), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const peer = await loadPeer(id)
  assertAccess(req.user, peer.owner_user_id, 'vpn.manage.own', 'vpn.manage.all')

  // Primero el kernel: si se borrara la fila y despues fallara el `wg set`, el
  // peer seguiria con acceso y ya no habria de donde sacar su clave para
  // quitarlo. Al reves, un borrado de fila que falle deja un peer sin acceso
  // que todavia figura -- molesto, pero no un agujero.
  await wgEngine.removePeer(peer.public_key, peer.interface).catch(() => {})
  await db('vpn_peers').where({ id }).del()

  await audit.record(req, { action: 'vpn.peer.delete', targetType: 'vpn_peer', targetId: id, details: { label: peer.label, address: peer.address } })
  return noContent(res)
}))

// --- Credenciales ------------------------------------------------------------

/**
 * El `.conf` y el QR se regeneran a pedido, no se guardan.
 *
 * La clave privada esta cifrada en la base justamente para esto: que el dueno
 * pueda volver a bajar la configuracion cuando se le pierda el dispositivo, sin
 * tener que dar de baja al integrante y crearlo de nuevo con otra direccion.
 *
 * El resto del contenido -- endpoint, MTU, AllowedIPs -- se arma en el momento,
 * asi que una VM nueva o un cambio de puerto se reflejan sin tocar nada.
 */
router.get('/peers/:id/config', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const peer = await loadPeer(Number(req.params.id))
  assertAccess(req.user, peer.owner_user_id, 'vpn.read.own', 'vpn.read.all')

  const network = await loadNetwork(peer.vpn_network_id)
  const { text } = await wgConfig.buildClientConfig(peer, network)

  await audit.record(req, { action: 'vpn.peer.config', targetType: 'vpn_peer', targetId: peer.id, details: { label: peer.label } })

  res.type('text/plain; charset=utf-8')
  res.set('Content-Disposition', `attachment; filename="${wgConfig.fileNameFor(network, peer)}"`)
  return res.send(text)
}))

router.get('/peers/:id/qr', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const peer = await loadPeer(Number(req.params.id))
  assertAccess(req.user, peer.owner_user_id, 'vpn.read.own', 'vpn.read.all')

  const network = await loadNetwork(peer.vpn_network_id)
  const { text, allowedIps } = await wgConfig.buildClientConfig(peer, network)

  await audit.record(req, { action: 'vpn.peer.config', targetType: 'vpn_peer', targetId: peer.id, details: { label: peer.label, via: 'qr' } })

  return ok(res, {
    qr: await wgConfig.buildQr(text),
    config: text,
    config_filename: wgConfig.fileNameFor(network, peer),
    allowed_ips: allowedIps
  })
}))

module.exports = router
