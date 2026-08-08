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
 * Publicar un puerto es, y es SOLO, exponerlo a internet. Por lo tanto exige una
 * IP publica.
 *
 * Hubo un tiempo en que una VM sin IP publica tambien "abria puertos", pero eso
 * no publicaba nada: era una regla de firewall hacia la red interna, disfrazada
 * de port-forward y con la misma pantalla que la funcion que si publica. Dos
 * cosas distintas con un solo nombre.
 *
 * Ahora la red interna va abierta desde los origenes de confianza de la VM (sus
 * maquinas hermanas y las redes VPN que la autorizan), asi que no hay ninguna
 * lista que mantener de ese lado. La unica lista que existe gobierna la
 * exposicion a internet, y sin direccion publica no tiene a que aplicarse.
 */
function resolvePortMode (vm) {
  // Legacy: la publica vive adentro del huesped y la VM cuelga de `wanip`.
  if (vm.bridge_mode === 'dedicated_ip' && vm.ip_address) return 'dedicated_ip'
  // Modelo nuevo: privada fija + publica del host, publicada con NAT 1:1.
  if (vm.bridge_mode === 'nat_shared' && vm.private_ip && vm.ip_address) return 'public_nat'

  if (vm.bridge_mode === 'nat_shared' && vm.private_ip) {
    throw ApiError.badRequest(
      'Esta VM no tiene IP publica, asi que no hay nada que publicar. Sus servicios ya son ' +
      'alcanzables desde tus otras maquinas y desde las redes VPN que la tengan autorizada. ' +
      'Si necesitas exponer un servicio a internet, agregale una IP publica.'
    )
  }
  throw ApiError.badRequest('La VM todavia no tiene una IP asignada: no se pueden abrir puertos')
}

/** El puerto de administracion de una VM segun su sistema: RDP o SSH. */
function puertoDeAcceso (osFamily) {
  return osFamily === 'windows' ? 3389 : 22
}

/**
 * Sortea un puerto publico libre dentro del rango ofuscado.
 *
 * El 22 y el 3389 NUNCA se publican en su valor real: son los dos puertos que
 * cualquiera escanea primero, y publicarlos tal cual anula el unico beneficio
 * de ofuscarlos. Vale al crear la VM, al agregarle una IP publica y al volver a
 * abrir el acceso despues de haberlo cerrado -- las tres son la misma decision.
 *
 * El sorteo busca duplicados en TODO el panel, y ese espacio lo comparte con
 * los puertos de las VMs NAT (que no se ofuscan pero pueden caer en este rango
 * si el usuario abre, digamos, el 32000). El efecto es que un candidato se
 * descarta de mas: cuesta un reintento entre 5565 opciones y no vale un join
 * contra network_bridges adentro del loop.
 */
async function sortearPuertoOfuscado () {
  const { obfuscatedPortMin: min, obfuscatedPortMax: max } = config.network
  for (let attempt = 0; attempt < 20; attempt++) {
    const candidate = min + Math.floor(Math.random() * (max - min))
    const dup = await db('vm_port_forwards').where({ public_port: candidate, protocol: 'tcp' }).first()
    if (!dup) return candidate
  }
  throw new Error('No se encontro un puerto ofuscado libre tras 20 intentos')
}

async function listPorts (vmId) {
  return db('vm_port_forwards').where({ vm_id: vmId }).orderBy('id')
}

async function openPort (vmId, { publicPort, privatePort, protocol, label }) {
  const vm = await loadVmForNetwork(vmId)
  const mode = resolvePortMode(vm)

  // Los dos modos que llegan hasta aca (`dedicated_ip` y `public_nat`) publican
  // a internet, asi que valen las mismas reglas para los dos.
  //
  // Sin puerto publico explicito, se usa el mismo numero que el privado (caso
  // comun: "abrime el 8080"). El check de duplicado de abajo cubre la colision.
  if (publicPort === undefined) publicPort = privatePort

  // El puerto de acceso (22/3389) se publica SIEMPRE ofuscado, se llegue por
  // donde se llegue. Sin esto, el usuario podia borrar el forward que le armo
  // el panel y no tenia como rehacerlo: abrir el 3389 le publicaba el 3389 en
  // limpio -- lo que la spec no permite -- y elegir un numero del rango
  // ofuscado lo rechazaba el propio check de mas abajo. Cerrar el acceso y
  // volver a abrirlo es un caso previsto, no una excepcion.
  const esAcceso = protocol === 'tcp' && privatePort === puertoDeAcceso(vm.os_family)
  if (esAcceso) {
    if (publicPort !== privatePort) {
      throw ApiError.badRequest(
        `El ${privatePort} se publica siempre en un puerto sorteado, no en uno elegido: ` +
        'es lo que hace que no aparezca en el primer escaneo. Abrilo sin indicar puerto publico.'
      )
    }
    publicPort = await sortearPuertoOfuscado()
    if (!label) label = vm.os_family === 'windows' ? 'rdp-obfuscated' : 'ssh-obfuscated'
  }

  // Techo de la infraestructura: por encima de `publicPortMax` el trafico no
  // llega al host, asi que aceptar el forward seria publicar un puerto muerto.
  // El piso no responde a nada de la red (ver el comentario en `config`), asi
  // que los dos limites se informan por separado: decirle a alguien que el 80
  // "no llega al host" seria mentirle.
  const { publicPortMin: minPub, publicPortMax: maxPub } = config.network
  if (!esAcceso && publicPort > maxPub) {
    throw ApiError.badRequest(`El puerto publico no puede superar ${maxPub}: por encima de ese numero el trafico no llega al host y el puerto quedaria publicado pero muerto`)
  }
  if (!esAcceso && publicPort < minPub) {
    throw ApiError.badRequest(`El puerto publico debe ser ${minPub} o mayor`)
  }

  // La reserva del rango vale para lo que ELIGE el usuario, no para lo que
  // sortea el panel: si no, el acceso no se podria volver a abrir nunca.
  if (!esAcceso && publicPort >= config.network.obfuscatedPortMin && publicPort <= config.network.obfuscatedPortMax) {
    throw ApiError.badRequest(`El rango ${config.network.obfuscatedPortMin}-${config.network.obfuscatedPortMax} esta reservado para SSH/RDP ofuscados`)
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

  // El indice unico de la tabla es (vm_id, private_port, protocol), asi que sin
  // este chequeo abrir dos veces el mismo puerto de la VM se iba como error
  // crudo de la base ("Ya existe un registro con ese valor unico"), que no le
  // dice nada a nadie. Se nota sobre todo en el 22/3389: como su puerto publico
  // se sortea, el chequeo de arriba nunca lo agarra.
  const dupPrivado = await db('vm_port_forwards').where({ vm_id: vmId, private_port: privatePort, protocol }).first()
  if (dupPrivado) {
    throw ApiError.conflict(
      `La VM ya tiene publicado su puerto ${privatePort}/${protocol}, en el ${dupPrivado.public_port}. ` +
      'Cerra ese primero si querés volver a publicarlo.'
    )
  }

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

/**
 * Corta los flujos YA establecidos entre los integrantes de una red VPN y unas
 * VMs determinadas. Se llama al sacarle maquinas a una red o al deshabilitarla.
 *
 * Hace falta por el mismo motivo que en `setEgress`: quitarle una maquina a una
 * red saca su subred del set de origenes autorizados, pero eso solo decide sobre
 * conexiones NUEVAS. Lo que ya estaba abierto lo sigue dejando pasar
 * `ct state established,related accept`, asi que un RDP en curso sobrevive al
 * cambio y el permiso "parece que no se aplico" hasta que el integrante se
 * desconecta.
 *
 * No se puede resolver en el ruleset como los dos cortes totales de la VPN, que
 * van ANTES del accept de established (ver nftGenerator): aquellos son reglas de
 * `drop` explicitas y esto es la AUSENCIA de una regla de `accept`, que no tiene
 * donde adelantarse.
 *
 * Se borra por `-s <subred> -d <ip-vm>` y no por `-s <subred>` a secas: el
 * integrante puede seguir teniendo acceso legitimo a OTRAS maquinas de la misma
 * red, y esas sesiones no se tocan.
 */
async function cortarAccesoVpn (subnetCidr, ips) {
  if (!subnetCidr) return
  for (const ip of [...new Set(ips)].filter(Boolean)) {
    await flushConntrack('-s', subnetCidr, '-d', ip)
  }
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
 * Solo lo tiene una VM CON IP publica: SSH/RDP en un puerto alto sorteado. Sin
 * publica no se crea nada -- ver el comentario de abajo.
 *
 * Devuelve `{ mode, port, obfuscated }`, o `null` si la VM no tiene IP publica.
 */
async function provisionDefaultPorts (vmId, { os = 'linux' } = {}) {
  const vm = await loadVmForNetwork(vmId)
  const privatePort = puertoDeAcceso(os)

  // Sin IP publica NO se crea ningun forward, y eso es el modelo, no un olvido:
  // la VM ya es alcanzable en TODOS sus puertos desde sus origenes de confianza
  // -- las otras maquinas de su dueño y las redes VPN que la autoricen -- y la
  // consola del panel entra aunque no haya red. Publicar un puerto ahi seria
  // exponer a internet lo unico que no hace falta exponer.
  if (!vm.ip_address) return null

  const label = os === 'windows' ? 'rdp-obfuscated' : 'ssh-obfuscated'
  const publicPort = await sortearPuertoOfuscado()

  // `kind: 'user'` y no 'system'. El 'system' existia como seguro contra dejarse
  // afuera de la propia maquina: exige `network.ports.manage.system`, que el rol
  // Usuario no tiene, asi que el dueño no podia cerrar su SSH/RDP publicado ni
  // queriendo. Ese seguro ya no hace falta y estorba: hay dos vias de entrada que
  // no dependen de este puerto -- la consola del panel, que anda aunque la VM no
  // tenga red, y las redes VPN, que llegan a la maquina entera. Querer esconder
  // del todo el RDP y no poder es un caso de uso legitimo, no un error a evitar.
  await db('vm_port_forwards').insert({ vm_id: vmId, public_port: publicPort, private_port: privatePort, protocol: 'tcp', kind: 'user', label })
  await syncAllRules()
  // El modo sale de `resolvePortMode` y no de una constante: estaba fijo en
  // 'dedicated_ip', que era cierto cuando publicar implicaba IP dedicada y hoy
  // le miente al caso mas comun (NAT con publica). Nadie lo lee todavia, pero
  // un campo que miente se lee tarde o temprano.
  return { mode: resolvePortMode(vm), port: publicPort, obfuscated: true }
}

module.exports = {
  syncAllRules,
  puertoDeAcceso,
  cortarAccesoVpn,
  resolvePortMode,
  listPorts,
  openPort,
  closePort,
  setEgress,
  provisionDefaultPorts,
  auditIsolation
}
