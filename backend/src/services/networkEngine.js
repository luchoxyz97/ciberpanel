'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const db = require('../db/knex')
const config = require('../config')
const nftGenerator = require('./nftGenerator')
const nftApply = require('./nftApply')
const libvirtDomain = require('./libvirtDomain')
const { ipToInt } = require('./privateIpAllocator')
const { ApiError } = require('../utils/errors')

const exec = promisify(execFile)

/**
 * Aplica siempre el ruleset COMPLETO (nunca incremental): con el volumen de
 * reglas esperado (17 IPs, decenas de forwards) regenerar todo es instantaneo
 * y elimina cualquier drift acumulado. `applyRulesForVm(vmId)` es un alias de
 * `syncAllRules()` con un motivo distinto para el log de auditoria -no
 * regenera solo lo de esa VM- para no confundir a quien lea el nombre.
 */

async function loadState () {
  const bridges = await db('network_bridges').select('*')
  const vms = await db('vms')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .select(
      'vms.id', 'vms.name', 'vms.internet_egress', 'vms.private_ip',
      // `owner_user_id` es lo que permite que el firewall distinga de quien es
      // cada VM: sin el, las reglas de la VPN no pueden acotarse por dueno.
      'vms.owner_user_id',
      'ip_pool.ip_address', 'network_bridges.name as bridge_name', 'network_bridges.mode as bridge_mode'
    )
  const portForwards = await db('vm_port_forwards').where({ enabled: true }).select('*')
  const settings = await db('network_settings').where({ id: 1 }).first()

  // Que subredes VPN estan habilitadas a alcanzar cada VM.
  //
  // El join arranca en la tabla de autorizaciones, o sea que una red sin filas
  // no aporta a ninguna VM: una red recien creada no abre nada hasta que su
  // dueno elija las maquinas. La condicion sobre `users.status` es la que hace
  // que suspender una cuenta le cierre el tunel en el proximo sync, sin depender
  // de que la ruta de suspension haya llegado a correr entera.
  //
  // `vpn_networks.owner_user_id = vms.owner_user_id` en el join no es
  // redundante con la validacion de la ruta: es la red de contencion. Si una VM
  // cambiara de dueno y quedara una autorizacion vieja sin limpiar, esta
  // condicion la ignora igual, y el acceso se corta en el proximo sync en vez de
  // sobrevivir a la transferencia.
  const vpnAutorizaciones = await db('vpn_network_vms')
    .join('vpn_networks', 'vpn_networks.id', 'vpn_network_vms.vpn_network_id')
    .join('vms', 'vms.id', 'vpn_network_vms.vm_id')
    .join('users', 'users.id', 'vpn_networks.owner_user_id')
    .where('vpn_networks.enabled', true)
    .andWhere('users.status', 'active')
    .whereRaw('vpn_networks.owner_user_id = vms.owner_user_id')
    .select('vpn_network_vms.vm_id', 'vpn_networks.subnet_cidr')

  const vpnSubnetsByVm = {}
  for (const fila of vpnAutorizaciones) {
    ;(vpnSubnetsByVm[fila.vm_id] ||= []).push(fila.subnet_cidr)
  }

  // El CIDR ENTERO de la VPN entra como destino interno, y no las subredes una
  // por una, por dos motivos distintos:
  //
  //  1. `premark` usa `ip daddr != @internos` para no marcar el trafico interno.
  //     La respuesta de una VM NAT a un peer tiene que quedar en la tabla
  //     `main`; si se marca, se va por `default dev wg0` -- fuera del host.
  //  2. Un peer de una red deshabilitada no debe empezar a recibir respuestas
  //     ruteadas por el tunel de salida. Con el pool completo el ruteo es
  //     estable, y quien decide el ALCANCE real son los sets `origenes_*`, que
  //     si se arman subred por subred y por dueno.
  const vpnCidr = config.network.vpn.cidr
  const internalSources = vpnCidr ? [vpnCidr] : []

  return {
    bridges,
    vms,
    portForwards,
    internalSources,
    vpnCidr,
    vpnSubnetsByVm,
    cutoverActive: Boolean(settings && settings.cutover_active)
  }
}

async function syncAllRules () {
  const state = await loadState()
  const text = nftGenerator.buildRulesetText({ tableName: config.network.nftTableName, ...state })
  await nftApply.applyRuleset(text)
  return state
}

async function loadVmForNetwork (vmId) {
  const vm = await db('vms')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .where('vms.id', vmId)
    .select('vms.*', 'ip_pool.ip_address', 'network_bridges.name as bridge_name', 'network_bridges.mode as bridge_mode')
    .first()
  if (!vm) throw ApiError.notFound(`No existe la VM ${vmId}`)
  return vm
}

/**
 * Los dos modos publican puertos, pero no significan lo mismo:
 *
 *  - `dedicated_ip`: el puerto se publica a INTERNET, con DNAT sobre la IP
 *    propia de la VM. Hay un puerto publico (traducible, ofuscable) y uno
 *    privado, y rige el techo de la infraestructura.
 *  - `nat_shared`: el puerto se abre a los ORIGENES INTERNOS -- las otras VMs
 *    de la red privada y, mas adelante, los peers de la VPN. No hay DNAT ni IP
 *    publica: publico y privado son el mismo numero.
 *
 * Reemplaza a `assertDedicated`, que rechazaba de plano el segundo caso porque
 * cuando se escribio la unica lectura posible de "abrir un puerto" era hacia
 * internet.
 */
function resolvePortMode (vm) {
  if (vm.bridge_mode === 'dedicated_ip' && vm.ip_address) return 'dedicated_ip'
  if (vm.bridge_mode === 'nat_shared' && vm.private_ip) return 'nat_shared'
  throw ApiError.badRequest('La VM todavia no tiene una IP asignada: no se pueden abrir puertos')
}

async function listPorts (vmId) {
  return db('vm_port_forwards').where({ vm_id: vmId }).orderBy('id')
}

async function openPort (vmId, { publicPort, privatePort, protocol, label }) {
  const vm = await loadVmForNetwork(vmId)
  const mode = resolvePortMode(vm)

  if (mode === 'nat_shared') {
    // Sin DNAT no hay dos numeros. Pedir uno distinto seria pedir una traduccion
    // que no existe, y aceptarlo en silencio dejaria al panel mostrando un
    // puerto publicado que nadie abre.
    if (publicPort !== undefined && publicPort !== privatePort) {
      throw ApiError.badRequest('En NAT compartida el puerto es uno solo: el publico y el privado tienen que coincidir')
    }
    publicPort = privatePort

    // Ni el techo de `publicPortMax` ni la reserva del rango ofuscado se
    // aplican en este modo, y no es un olvido:
    //  - el techo es el limite de lo que llega AL HOST desde internet, y este
    //    trafico no entra por ahi: va de una VM a otra dentro del bridge;
    //  - la ofuscacion existe para esconderse de los escaneos de internet, y a
    //    una VM NAT internet no llega. Reservar el rango solo lograria prohibir
    //    puertos validos por una razon que no aplica.
  } else {
    // Sin puerto publico explicito, se usa el mismo numero que el privado
    // (caso comun: "abrime el 8080"). El check de duplicado de abajo cubre la
    // colision si ya esta tomado.
    if (publicPort === undefined) publicPort = privatePort

    // Techo de la infraestructura: por encima de `publicPortMax` el trafico no
    // llega al host, asi que aceptar el forward seria publicar un puerto muerto.
    const { publicPortMin: minPub, publicPortMax: maxPub } = config.network
    if (publicPort < minPub || publicPort > maxPub) {
      throw ApiError.badRequest(`El puerto publico debe estar entre ${minPub} y ${maxPub}: fuera de ese rango el trafico no llega al host`)
    }

    if (publicPort >= config.network.obfuscatedPortMin && publicPort <= config.network.obfuscatedPortMax) {
      throw ApiError.badRequest(`El rango ${config.network.obfuscatedPortMin}-${config.network.obfuscatedPortMax} esta reservado para SSH/RDP ofuscados`)
    }
  }

  const [{ count }] = await db('vm_port_forwards').where({ vm_id: vmId }).count({ count: 'id' })
  if (Number(count) >= config.network.maxForwardsPerVm) {
    throw ApiError.conflict(`La VM ya tiene el maximo de ${config.network.maxForwardsPerVm} puertos abiertos`)
  }

  // El duplicado se busca dentro de la MISMA VM, no en todo el panel: cada VM
  // dedicada tiene su propia IP publica y el DNAT esta acotado por `ip daddr`,
  // asi que dos VMs distintas pueden publicar el mismo puerto sin pisarse. Con
  // un chequeo global, registrar el 443 de una VM se lo bloquearia a las otras
  // 16 IPs del pool para siempre.
  const dup = await db('vm_port_forwards').where({ vm_id: vmId, public_port: publicPort, protocol }).first()
  if (dup) throw ApiError.conflict(`La VM ya publica el puerto ${publicPort}/${protocol}`)

  const [id] = await db('vm_port_forwards').insert({
    vm_id: vmId, public_port: publicPort, private_port: privatePort, protocol, label: label || null, kind: 'user'
  })
  await syncAllRules()
  return db('vm_port_forwards').where({ id }).first()
}

async function closePort (vmId, portId, { allowSystem = false } = {}) {
  const row = await db('vm_port_forwards').where({ id: portId, vm_id: vmId }).first()
  if (!row) throw ApiError.notFound(`No existe el puerto ${portId} en la VM ${vmId}`)
  if (row.kind === 'system' && !allowSystem) {
    throw ApiError.forbidden('Ese forward es de sistema (SSH/RDP ofuscado): requiere network.ports.manage.system')
  }
  await db('vm_port_forwards').where({ id: portId }).del()
  await syncAllRules()
}

/**
 * Corta las conexiones salientes YA establecidas de una VM.
 *
 * La regla de nftables que bloquea el egress solo matchea `ct state new`, asi
 * que sin esto todo lo que ya estaba abierto (una descarga en curso, una sesion
 * SSH, o simplemente una entrada de conntrack reciente) sigue funcionando y el
 * toggle "parece que no hace nada".
 *
 * Se borra por `-s <ip>`, es decir por el origen ORIGINAL del flujo: eso alcanza
 * a lo que inicio la VM y deja intactas las conexiones entrantes (un servicio
 * publicado por port-forward sigue respondiendo, que es el comportamiento
 * esperado de "bloquear la salida a internet").
 */
async function flushConntrack (...selectores) {
  try {
    await exec('conntrack', ['-D', ...selectores])
  } catch (err) {
    // `conntrack -D` sale con codigo 1 cuando no habia nada que borrar: es el
    // caso normal, no un error. Cualquier otra falla tampoco debe tumbar el
    // toggle -- la regla de nftables ya quedo aplicada.
    if (!/0 flow entries/i.test(String(err.stderr || err.message))) {
      console.warn(`[network] no se pudo limpiar conntrack ${selectores.join(' ')}: ${err.message}`)
    }
  }
}

/**
 * Corta las conexiones YA establecidas de una VM al deshabilitar su egress.
 *
 * Sin esto el toggle "parece que no hace nada": lo que ya estaba abierto (una
 * descarga en curso, una sesion SSH) seguia funcionando porque el ruleset lo
 * dejaba pasar por `ct state established`.
 *
 * El alcance espeja al del ruleset (ver nftGenerator):
 *  - CON IP publica: los dos sentidos. La VM esta expuesta directo a internet,
 *    asi que cortarle la salida la aisla del todo.
 *  - SIN IP publica: solo `-s`, los flujos que ORIGINO la VM. Lo que entra a una
 *    VM NAT desde la red interna no lo toca el toggle de internet.
 *
 * En NAT el borrado es SELECTIVO. La regla de nftables solo descarta lo nuevo
 * hacia destinos NO internos (`ip daddr != @internos`), asi que un
 * `conntrack -D -s <ip>` a secas cortaria de mas: se llevaria puestas las
 * conexiones que la VM tenia abiertas contra sus vecinas, que son justo las que
 * el toggle NO tiene que tocar. Por eso se listan los flujos, se descartan los
 * que van a la red interna y se borra destino por destino.
 */
async function dropEstablishedEgress (vm, internalNets = []) {
  const hasPublicIp = Boolean(vm.ip_address)
  const address = vm.ip_address || vm.private_ip
  if (!address) return

  if (hasPublicIp) {
    // Con IP publica el corte es total -- entrante y saliente-- asi que no hay
    // nada que preservar y el borrado masivo es el correcto.
    await flushConntrack('-s', address)
    await flushConntrack('-d', address)
    return
  }

  for (const destino of await externalPeers(address, internalNets)) {
    await flushConntrack('-s', address, '-d', destino)
  }
}

/**
 * Destinos externos con los que la VM tiene conexiones abiertas.
 *
 * Se parsea `conntrack -L -s <ip>` en vez de usar `-D` directo porque conntrack
 * no sabe expresar "todos los destinos MENOS estos": solo acepta un destino
 * exacto. La lista es corta (las conexiones vivas de una VM) y esto corre en una
 * accion manual del usuario, no en un camino caliente.
 */
async function externalPeers (address, internalNets) {
  let salida
  try {
    const { stdout } = await exec('conntrack', ['-L', '-s', address])
    salida = stdout
  } catch (err) {
    // Sin la lista no se puede ser selectivo. Se degrada al borrado masivo: es
    // preferible cortar de mas -- el toggle tiene que NOTARSE-- a que un egress
    // "bloqueado" siga dejando pasar todo lo que ya estaba abierto.
    console.warn(`[network] no se pudo listar conntrack de ${address}, se borra en bloque: ${err.message}`)
    await flushConntrack('-s', address)
    return []
  }

  const destinos = new Set()
  for (const linea of salida.split('\n')) {
    const m = linea.match(/\bdst=(\d+\.\d+\.\d+\.\d+)/)
    if (!m) continue
    if (isInternal(m[1], internalNets)) continue
    destinos.add(m[1])
  }
  return [...destinos]
}

/** True si la IP cae dentro de alguno de los CIDR internos. */
function isInternal (ip, internalNets) {
  const dir = ipToInt(ip)
  return internalNets.some((cidr) => {
    const [base, prefixStr] = String(cidr).split('/')
    const prefix = Number(prefixStr)
    if (!Number.isFinite(prefix) || prefix < 0 || prefix > 32) return false
    // `>>> 0` en las dos puntas: los operadores bitwise de JS trabajan sobre
    // int32 CON SIGNO, y sin normalizar cualquier red 172.x/192.168.x sale
    // negativa y la comparacion falla en silencio (ver privateIpAllocator).
    const mascara = prefix === 0 ? 0 : ((~0 << (32 - prefix)) >>> 0)
    return ((dir & mascara) >>> 0) === ((ipToInt(base) & mascara) >>> 0)
  })
}

async function setEgress (vmId, enabled) {
  const vm = await loadVmForNetwork(vmId) // 404 si no existe
  await db('vms').where({ id: vmId }).update({ internet_egress: enabled, updated_at: db.fn.now() })
  // `syncAllRules` devuelve el estado que uso para generar: de ahi salen las
  // redes internas, sin volver a consultarlas.
  const state = await syncAllRules()

  // Al deshabilitar, el corte tiene que notarse en el acto.
  if (!enabled) await dropEstablishedEgress(vm, internalNetsFrom(state))
}

/**
 * Comprueba que las VMs NAT sigan con el aislamiento de puerto puesto.
 *
 * Devuelve una lista de avisos (vacia si esta todo bien). NO corrige: quitar el
 * aislamiento requiere `virsh edit` a mano, o sea una decision de alguien, y
 * volver a escribirle el XML a una VM por cuenta propia -- posiblemente
 * reiniciandola-- es peor que el problema que resuelve.
 *
 * Importa porque sin `<port isolated='yes'/>` el trafico entre dos VMs NAT se
 * resuelve dentro del bridge y nunca pasa por el hook `forward`: el firewall
 * este-oeste sigue **escrito** pero deja de aplicarse, y desde afuera las dos
 * situaciones se ven identicas.
 */
async function auditIsolation () {
  const natVms = await db('vms')
    .join('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .where('network_bridges.mode', 'nat_shared')
    .whereNotNull('vms.private_ip')
    .select('vms.name')

  const avisos = []
  for (const vm of natVms) {
    let xml
    try {
      xml = await libvirtDomain.runVirsh(['dumpxml', vm.name])
    } catch {
      // El dominio puede no existir todavia (alta en curso) o estar siendo
      // borrado. No es un hallazgo de seguridad, es una carrera.
      continue
    }
    if (!/<port[^>]*isolated=['"]yes['"]/.test(xml)) {
      avisos.push(`${vm.name} esta en NAT pero su interfaz NO tiene <port isolated='yes'/>: el firewall entre VMs no se le aplica`)
    }
  }
  return avisos
}

/** Los CIDR que cuentan como "red interna", derivados del mismo estado que el ruleset. */
function internalNetsFrom (state) {
  const subredes = state.bridges
    .filter((b) => b.mode === 'nat_shared' && b.enabled && b.subnet_cidr)
    .map((b) => b.subnet_cidr)
  return [...new Set([...subredes, ...(state.internalSources || [])])]
}

/**
 * Registra el puerto de acceso al terminar de aprovisionar una VM. Fase 2
 * (`vmProvisioning.createVm`) llama esto -- Fase 2 no toca nftables
 * directamente, delega toda la red a este servicio.
 *
 * Los dos modos lo tienen, pero apuntan a lugares distintos:
 *  - dedicada: SSH/RDP en un puerto alto sorteado, publicado a internet;
 *  - NAT: SSH/RDP en su puerto real, alcanzable solo desde la red interna.
 *
 * Devuelve `{ mode, port, obfuscated }`, o `null` si la VM no tiene ninguna IP.
 */
async function provisionDefaultPorts (vmId, { os = 'linux' } = {}) {
  const vm = await loadVmForNetwork(vmId)
  const privatePort = os === 'windows' ? 3389 : 22

  if (vm.bridge_mode === 'nat_shared' && vm.private_ip) {
    // SIN ofuscar, a proposito. La ofuscacion existe para que un escaneo de
    // internet no encuentre el 22/3389; a una VM NAT internet no llega, asi que
    // ofuscarlo no la esconde de nadie -- lo unico que lograria es que el vecino
    // legitimo, la otra VM del mismo proyecto, no la encuentre.
    //
    // `kind: 'user'` y no 'system': este puerto el dueño lo tiene que poder
    // cerrar, y 'system' exige `network.ports.manage.system`, que un usuario
    // comun no tiene. Que lo haya creado el panel no lo vuelve intocable.
    await db('vm_port_forwards').insert({
      vm_id: vmId,
      public_port: privatePort,
      private_port: privatePort,
      protocol: 'tcp',
      kind: 'user',
      label: os === 'windows' ? 'rdp (red interna)' : 'ssh (red interna)'
    })
    await syncAllRules()
    return { mode: 'nat_shared', port: privatePort, obfuscated: false }
  }

  if (vm.bridge_mode !== 'dedicated_ip' || !vm.ip_address) return null

  const label = os === 'windows' ? 'rdp-obfuscated' : 'ssh-obfuscated'
  const { obfuscatedPortMin: min, obfuscatedPortMax: max } = config.network

  // El sorteo busca duplicados en TODO el panel, y ese espacio ahora lo comparte
  // con los puertos de las VMs NAT (que no se ofuscan pero pueden caer en este
  // rango si el usuario abre, digamos, el 32000). El efecto es que un candidato
  // se descarta de mas: cuesta un reintento entre 5565 opciones y no vale un
  // join contra network_bridges adentro del loop.
  let publicPort = null
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = min + Math.floor(Math.random() * (max - min))
    const dup = await db('vm_port_forwards').where({ public_port: candidate, protocol: 'tcp' }).first()
    if (!dup) { publicPort = candidate; break }
  }
  if (publicPort === null) throw new Error('No se encontro un puerto ofuscado libre tras 20 intentos')

  await db('vm_port_forwards').insert({ vm_id: vmId, public_port: publicPort, private_port: privatePort, protocol: 'tcp', kind: 'system', label })
  await syncAllRules()
  return { mode: 'dedicated_ip', port: publicPort, obfuscated: true }
}

module.exports = {
  syncAllRules,
  loadVmForNetwork,
  resolvePortMode,
  listPorts,
  openPort,
  closePort,
  setEgress,
  provisionDefaultPorts,
  auditIsolation
}
