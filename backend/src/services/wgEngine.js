'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const db = require('../db/knex')
const config = require('../config')

const exec = promisify(execFile)

/**
 * Peers de WireGuard en el kernel. Es a `wg` lo que `hostRoute.js` es a `ip`:
 * un envoltorio delgado, idempotente, sin estado propio.
 *
 * La fuente de verdad de QUE peers deben existir es la base; el kernel es el
 * reflejo. `syncAllPeers()` reconcilia en las dos direcciones -- agrega los que
 * faltan y **quita los que sobran**. Reconciliar en un solo sentido es la
 * trampa clasica: un peer borrado de la base mientras el proceso estaba caido
 * se queda en el kernel para siempre, con acceso pleno y sin aparecer en
 * ninguna pantalla.
 *
 * Nada de esto persiste en `wg2.conf`: el archivo lo administra el operador y
 * solo tiene la interfaz. Los peers se reponen desde la base al arrancar, que
 * es lo que hace que un `wg-quick down/up` no pierda a nadie.
 */

const IFACE = () => config.network.vpn.interface

async function wg (args) {
  try {
    return (await exec('wg', args)).stdout
  } catch (err) {
    const msg = String(err.stderr || err.message || '').trim()
    throw new Error(`wg ${args[0]} fallo: ${msg}`)
  }
}

/**
 * Alta o modificacion de un peer. `wg set` es idempotente por diseno: repetirlo
 * con la misma clave reemplaza sus `allowed-ips` en vez de duplicarlo, asi que
 * sirve igual para crear que para reasignarle la direccion.
 *
 * `allowed-ips` con `/32` y solo el suyo: eso es *cryptokey routing*, y es lo
 * que hace que un peer no pueda mandar paquetes con la direccion de otro -- el
 * kernel los descarta antes de que lleguen a nftables. El aislamiento entre
 * integrantes no depende del firewall; el firewall lo refuerza.
 */
async function addPeer (publicKey, address, iface = IFACE()) {
  await wg(['set', iface, 'peer', publicKey, 'allowed-ips', `${address}/32`])
}

async function removePeer (publicKey, iface = IFACE()) {
  await wg(['set', iface, 'peer', publicKey, 'remove'])
}

/**
 * El estado vivo de todos los peers, en UNA sola llamada.
 *
 * `wg show <iface> dump` devuelve TSV: la primera linea es la interfaz
 * (clave privada, clave publica, puerto, fwmark) y las siguientes son un peer
 * cada una. La privada de la primera linea NO se lee ni se propaga.
 */
async function listPeers (iface = IFACE()) {
  const stdout = await wg(['show', iface, 'dump'])
  const lineas = stdout.split('\n').filter(Boolean)

  return lineas.slice(1).map((linea) => {
    const [publicKey, , endpoint, allowedIps, handshake, rx, tx] = linea.split('\t')
    return {
      publicKey,
      // `(none)` es literal en la salida de wg cuando el peer nunca se conecto.
      endpoint: endpoint === '(none)' ? null : endpoint,
      allowedIps,
      // Epoch UNIX real del kernel, en segundos, o 0 si nunca hubo handshake.
      // Se devuelve tal cual, sin convertirlo a Date: la unica resta segura
      // contra el reloj de Node es contra un epoch que vino del mismo reloj, y
      // este viene del kernel. Quien lo formatea es el navegador.
      lastHandshake: Number(handshake) || null,
      rxBytes: Number(rx) || 0,
      txBytes: Number(tx) || 0
    }
  })
}

/** ¿Existe la interfaz? Sirve para degradar con un mensaje util, no con un 500. */
async function interfaceExists (iface = IFACE()) {
  try {
    await wg(['show', iface, 'public-key'])
    return true
  } catch {
    return false
  }
}

/**
 * True si la interfaz tiene puesta su `FwMark`.
 *
 * Sin ella la VPN **no cierra un solo handshake**, y el sintoma engana tanto que
 * vale la pena detectarlo desde el panel: el paquete del cliente ENTRA -- `wg`
 * cuenta el trafico y muestra el peer con su endpoint real -- pero la respuesta
 * sale con la IP privada del host por la interfaz equivocada, asi que el cliente
 * la descarta y se queda en "0 B recibido / Nunca se conecto". Parece un
 * problema de firewall o de MTU y no es ninguno de los dos (ver README, seccion
 * "FwMark = 0x2").
 *
 * Es un chequeo de configuracion del OPERADOR: `wg2.conf` no lo administra el
 * panel. Por eso se informa y no se corrige.
 */
async function fwmarkPuesta (iface = IFACE()) {
  try {
    const valor = (await wg(['show', iface, 'fwmark'])).trim()
    // `wg show <if> fwmark` devuelve "off" cuando no hay ninguna.
    return valor !== '' && valor !== 'off'
  } catch {
    // La interfaz no existe. Eso ya lo informa `interfaceExists`; no hay que
    // sumar un segundo cartel diciendo lo mismo de otra forma.
    return true
  }
}

/** La clave publica del servidor, que es lo que va en el `[Peer]` del cliente. */
async function serverPublicKey (iface = IFACE()) {
  return (await wg(['show', iface, 'public-key'])).trim()
}

/**
 * Reconciliacion completa kernel <- base.
 *
 * Se llama al arrancar el servidor y en el reconcile periodico. Devuelve lo que
 * hizo para que quede en el log: un sync que corrige de mas es una senal, no
 * una operacion silenciosa.
 *
 * Un peer deshabilitado, o de una red deshabilitada, cuenta como "no debe
 * existir": esa es la via por la que suspender una cuenta corta el tunel.
 */
async function syncAllPeers (iface = IFACE()) {
  if (!(await interfaceExists(iface))) {
    return { skipped: true, reason: `la interfaz ${iface} no existe en el host` }
  }

  const esperados = await db('vpn_peers')
    .join('vpn_networks', 'vpn_networks.id', 'vpn_peers.vpn_network_id')
    .join('users', 'users.id', 'vpn_networks.owner_user_id')
    .where('vpn_peers.enabled', true)
    .andWhere('vpn_networks.enabled', true)
    .andWhere('vpn_networks.interface', iface)
    // Una cuenta suspendida no conserva el tunel. Se filtra aca ademas de en la
    // ruta de suspension porque esto corre periodicamente: si aquella fallara a
    // mitad de camino, el reconcile la termina igual.
    .andWhere('users.status', 'active')
    // Suspension del SERVICIO VPN: sin saldo, o sin maquinas privadas activas a
    // las que llegar. Va en una columna aparte de `enabled` porque aquella es la
    // voluntad del dueño -- el boton "deshabilitar" de la pantalla-- y reusarla
    // haria que reanudar por saldo prenda redes que el usuario habia apagado a
    // proposito.
    //
    // Su GEMELA vive en `networkEngine.loadState`: esta consulta decide QUIEN
    // levanta el tunel y aquella decide A QUE llega. Cualquier condicion nueva
    // tiene que aparecer en las dos, o el tunel queda arriba con las reglas
    // caidas -- o al reves, que es peor: acceso concedido sin que ninguna
    // pantalla lo muestre.
    .andWhere('vpn_networks.admin_suspended', 0)
    .select('vpn_peers.public_key', 'vpn_peers.address')

  const enKernel = await listPeers(iface)

  const porClave = new Map(esperados.map(p => [p.public_key, p.address]))
  const presentes = new Map(enKernel.map(p => [p.publicKey, p.allowedIps]))

  const agregados = []
  for (const [publicKey, address] of porClave) {
    // Tambien se reaplica cuando la direccion cambio: `allowed-ips` desfasado es
    // un peer que conecta y no llega a ningun lado.
    if (presentes.get(publicKey) !== `${address}/32`) {
      await addPeer(publicKey, address, iface)
      agregados.push(publicKey)
    }
  }

  const quitados = []
  for (const publicKey of presentes.keys()) {
    if (!porClave.has(publicKey)) {
      await removePeer(publicKey, iface)
      quitados.push(publicKey)
    }
  }

  return { skipped: false, esperados: porClave.size, agregados, quitados }
}

/**
 * Vuelca el ultimo handshake de cada peer a la base.
 *
 * Es CACHE, para que el listado no dependa de que la interfaz exista ni lance
 * un proceso por request. El valor vivo lo sigue mandando `listPeers`.
 */
async function refreshHandshakes (iface = IFACE()) {
  if (!(await interfaceExists(iface))) return 0

  const peers = await listPeers(iface)
  let actualizados = 0

  for (const peer of peers) {
    if (!peer.lastHandshake) continue
    // `db.raw('FROM_UNIXTIME(?)')` y no `new Date(...)`: el epoch viene del
    // kernel y la columna la interpreta MariaDB en su propia zona. Dejar que la
    // base haga la conversion evita el desfasaje de 3 horas que ya aparecio dos
    // veces en este proyecto al mezclar relojes.
    actualizados += await db('vpn_peers')
      .where({ public_key: peer.publicKey })
      .update({ last_handshake_at: db.raw('FROM_UNIXTIME(?)', [peer.lastHandshake]) })
  }

  return actualizados
}

module.exports = {
  addPeer,
  removePeer,
  listPeers,
  interfaceExists,
  fwmarkPuesta,
  serverPublicKey,
  syncAllPeers,
  refreshHandshakes
}
