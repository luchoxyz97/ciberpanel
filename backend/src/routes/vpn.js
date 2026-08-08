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
const vpnAllocator = require('../services/vpnAllocator')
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
 * El alcance real de un peer NO lo define esta ruta sino nftables
 * (`nftGenerator`), que arma un set de origenes por dueno. Aca solo se decide
 * quien puede administrar que.
 */

const router = express.Router()
router.use(authenticate)

const VER = ['vpn.read.own', 'vpn.read.all']
const ADMINISTRAR = ['vpn.manage.own', 'vpn.manage.all']

const networkSchema = z.object({
  name: z.string().trim().min(1).max(64)
})

const networkPatchSchema = nonEmptyPatch(z.object({
  name: z.string().trim().min(1).max(64).optional(),
  enabled: z.boolean().optional()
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
  const query = db('vpn_networks')
    .leftJoin('vpn_peers', 'vpn_peers.vpn_network_id', 'vpn_networks.id')
    .groupBy('vpn_networks.id')
    .select('vpn_networks.*')
    .count({ peer_count: 'vpn_peers.id' })
    .orderBy('vpn_networks.id')

  if (!hasPermission(req.user, 'vpn.read.all')) query.where('vpn_networks.owner_user_id', req.user.id)

  const rows = await query
  return ok(res, rows.map(r => ({
    ...r,
    enabled: Boolean(r.enabled),
    peer_count: Number(r.peer_count),
    capacity: vpnAllocator.capacityPerNetwork()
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

  let id
  await db.transaction(async (trx) => {
    const subnet = await vpnAllocator.allocateNetworkSubnet(trx)
    ;[id] = await trx('vpn_networks').insert({
      owner_user_id: ownerUserId,
      name: req.body.name,
      subnet_cidr: subnet,
      interface: config.network.vpn.interface
    })
  })

  // La red todavia no tiene integrantes, asi que no hay nada que cargar en el
  // kernel; lo que si cambia es el firewall: su subred pasa a ser un origen
  // habilitado para las VMs de este usuario.
  await networkEngine.syncAllRules()

  await audit.record(req, { action: 'vpn.network.create', targetType: 'vpn_network', targetId: id, details: { name: req.body.name } })
  return created(res, await loadNetwork(id))
}))

router.get('/networks/:id', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const network = await loadNetwork(Number(req.params.id))
  assertAccess(req.user, network.owner_user_id, 'vpn.read.own', 'vpn.read.all')
  return ok(res, { ...network, enabled: Boolean(network.enabled), capacity: vpnAllocator.capacityPerNetwork() })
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

  await db('vpn_networks').where({ id }).update({ ...req.body, updated_at: db.fn.now() })

  // Deshabilitar una red tiene que cortar los tuneles YA, no en el proximo
  // reconcile: `syncAllPeers` saca del kernel a todos sus integrantes, y
  // `syncAllRules` saca su subred del set de origenes del dueno.
  await wgEngine.syncAllPeers(network.interface)
  await networkEngine.syncAllRules()

  await audit.record(req, { action: 'vpn.network.update', targetType: 'vpn_network', targetId: id, details: req.body })
  return ok(res, await loadNetwork(id))
}))

router.delete('/networks/:id', authorizeAny(...ADMINISTRAR), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const network = await loadNetwork(id)
  assertAccess(req.user, network.owner_user_id, 'vpn.manage.own', 'vpn.manage.all')

  // Las filas se van por CASCADE, pero el kernel no tiene FKs: hay que sacar los
  // peers a mano. Se leen ANTES de borrar, porque despues ya no estan.
  const claves = await db('vpn_peers').where({ vpn_network_id: id }).pluck('public_key')
  await db('vpn_networks').where({ id }).del()

  for (const clave of claves) {
    // Uno que falle no debe impedir que se quiten los demas: quedarse a mitad
    // de camino deja peers vivos que ya no figuran en ninguna pantalla.
    await wgEngine.removePeer(clave, network.interface).catch(() => {})
  }
  await networkEngine.syncAllRules()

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
    capacity: vpnAllocator.capacityPerNetwork()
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
  const { text, allowedIps } = await wgConfig.buildClientConfig(peer, network, network.owner_user_id)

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
  const { text } = await wgConfig.buildClientConfig(peer, network, peer.owner_user_id)

  await audit.record(req, { action: 'vpn.peer.config', targetType: 'vpn_peer', targetId: peer.id, details: { label: peer.label } })

  res.type('text/plain; charset=utf-8')
  res.set('Content-Disposition', `attachment; filename="${wgConfig.fileNameFor(network, peer)}"`)
  return res.send(text)
}))

router.get('/peers/:id/qr', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const peer = await loadPeer(Number(req.params.id))
  assertAccess(req.user, peer.owner_user_id, 'vpn.read.own', 'vpn.read.all')

  const network = await loadNetwork(peer.vpn_network_id)
  const { text, allowedIps } = await wgConfig.buildClientConfig(peer, network, peer.owner_user_id)

  await audit.record(req, { action: 'vpn.peer.config', targetType: 'vpn_peer', targetId: peer.id, details: { label: peer.label, via: 'qr' } })

  return ok(res, {
    qr: await wgConfig.buildQr(text),
    config: text,
    config_filename: wgConfig.fileNameFor(network, peer),
    allowed_ips: allowedIps
  })
}))

module.exports = router
