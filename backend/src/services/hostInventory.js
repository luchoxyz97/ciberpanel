'use strict'

/**
 * Lectura **read-only** del estado real del host: dominios libvirt, tamano de
 * los discos qcow2 y tabla de vecinos del bridge.
 *
 * Se usa para adoptar las VMs que ya existian antes del panel, y como consulta
 * de estado desde el resto del backend. No define, no modifica ni arranca nada:
 * toda la escritura sobre libvirt vive en `libvirtDomain.js`, que se apoya en
 * el `domainState` de aca.
 */

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const dns = require('node:dns/promises')
const net = require('node:net')
const config = require('../config')

const exec = promisify(execFile)

async function run (cmd, args) {
  const { stdout } = await exec(cmd, args, { maxBuffer: 16 * 1024 * 1024 })
  return stdout
}

function firstMatch (xml, regex) {
  const m = xml.match(regex)
  return m ? m[1] : null
}

/** Nombres de todos los dominios definidos en el host. */
async function listDomainNames () {
  const out = await run('virsh', ['-c', config.infra.libvirtUri, 'list', '--all', '--name'])
  return out.split('\n').map(s => s.trim()).filter(Boolean)
}

/** Estado actual de un dominio segun libvirt ('running', 'shut off', ...). */
async function domainState (name) {
  try {
    const out = await run('virsh', ['-c', config.infra.libvirtUri, 'domstate', name])
    return out.trim()
  } catch {
    return null
  }
}

/**
 * Estado de TODOS los dominios de una sola vez: `Map<nombre, estado>`.
 *
 * Existe para que el listado de VMs pueda mostrar el estado real sin pagar un
 * `domstate` por maquina: `virsh list --all` imprime nombre y estado de todo el
 * host en UN solo `fork+exec`, asi que el costo no crece con la cantidad de VMs.
 * Con `domainState` en un bucle, veinte VMs eran veinte procesos por refresco, y
 * el refresco es automatico.
 *
 * El parseo va por posicion y no por `split(/\s+/)`: el estado tiene ESPACIOS
 * ('shut off', 'in shutdown'), asi que se toman los dos primeros campos y todo
 * el resto de la linea es el estado. La cabecera se descarta buscando la linea
 * de guiones, que `virsh` siempre imprime.
 *
 *   Id   Name          State
 *   ----------------------------
 *   1    web-01        running
 *   -    win-ltsc-01   shut off
 */
function parseDomainList (out) {
  const map = new Map()
  const lines = String(out).split('\n')
  const sep = lines.findIndex(l => /^\s*-{3,}\s*$/.test(l))
  // Sin la linea de guiones no se puede saber donde termina la cabecera, y
  // adivinar significaria registrar un dominio llamado "Name" en estado "State".
  if (sep === -1) return map
  for (const line of lines.slice(sep + 1)) {
    const m = line.match(/^\s*\S+\s+(\S+)\s+(.+?)\s*$/)
    if (m) map.set(m[1], m[2])
  }
  return map
}

/** `parseDomainList` sobre el host de verdad. */
async function domainStates () {
  const out = await run('virsh', ['-c', config.infra.libvirtUri, 'list', '--all'])
  return parseDomainList(out)
}

/**
 * `domainStates` con una cache de 2 segundos.
 *
 * Mismo motivo que el `RESPUESTA_TTL_MS` de `vmUsage`: el listado se refresca
 * solo cada pocos segundos y basta con dos pestañas abiertas -- o un admin que ve
 * todas las VMs mientras el dueño ve las suyas-- para multiplicar los `virsh`
 * sobre el host. La ventana es corta a proposito: mas que eso y el refresco
 * automatico dejaria de sentirse inmediato, que es justo lo que se buscaba.
 *
 * Se cachea la PROMESA y no el resultado: dos pedidos simultaneos con la cache
 * vencida esperan la misma ejecucion en vez de lanzar dos. Un fallo no se
 * cachea -- se limpia la entrada-- para que un libvirt que se recupera no quede
 * dando error dos segundos de mas.
 */
const ESTADOS_TTL_MS = 2000
let estadosCache = null

async function domainStatesCached () {
  const ahora = Date.now()
  if (estadosCache && ahora - estadosCache.at < ESTADOS_TTL_MS) return estadosCache.promise
  const promise = domainStates()
  estadosCache = { at: ahora, promise }
  promise.catch(() => { if (estadosCache && estadosCache.promise === promise) estadosCache = null })
  return promise
}

/**
 * Tamano virtual del qcow2 en GiB, redondeado hacia arriba.
 * `-U` evita pedir el lock de escritura, que qemu ya tiene tomado si la VM
 * esta encendida; sin eso el comando falla en toda VM corriendo.
 */
async function diskSizeGb (path) {
  try {
    const out = await run('qemu-img', ['info', '-U', '--output=json', path])
    const info = JSON.parse(out)
    const bytes = info['virtual-size']
    return bytes ? Math.ceil(bytes / 1024 ** 3) : null
  } catch {
    return null
  }
}

/**
 * Mapa MAC -> IP leido de la tabla de vecinos del bridge de VMs. Es la unica
 * forma de saber que IP publica usa una VM adoptada, porque la configuracion
 * vive dentro del huesped (no hay DHCP que consultar).
 */
async function neighborsByMac (bridge = config.infra.bridge) {
  const map = new Map()
  try {
    const out = await run('ip', ['neigh', 'show', 'dev', bridge])
    for (const line of out.split('\n')) {
      const m = line.match(/^(\S+)\s+lladdr\s+(\S+)/)
      if (!m) continue
      const [, ip, mac] = m
      // Ignorar link-local (169.254.x) y quedarse con la primera IP por MAC.
      if (ip.startsWith('169.254.') || ip.includes(':')) continue
      if (!map.has(mac)) map.set(mac, ip)
    }
  } catch { /* el bridge puede no existir en un host de desarrollo */ }
  return map
}

/** Datos de un dominio parseados de su XML, mas el tamano real del disco. */
async function describeDomain (name) {
  const xml = await run('virsh', ['-c', config.infra.libvirtUri, 'dumpxml', name])

  const memKib = Number(firstMatch(xml, /<memory unit='KiB'>(\d+)<\/memory>/) || 0)
  // El puerto de la consola grafica se lee del XML EN VIVO y no de la fila de
  // `vms`, porque libvirt lo reasigna con `autoport='yes'` en cada arranque.
  const spicePort = Number(firstMatch(xml, /<graphics type='spice' port='(-?\d+)'/) || -1)
  const diskPath = firstMatch(xml, /<source file='([^']+\.qcow2)'/)

  return {
    name,
    libvirt_uuid: firstMatch(xml, /<uuid>([^<]+)<\/uuid>/),
    vcpus: Number(firstMatch(xml, /<vcpu[^>]*>(\d+)<\/vcpu>/) || 0),
    memory_mb: Math.round(memKib / 1024),
    disk_path: diskPath,
    disk_gb: diskPath ? await diskSizeGb(diskPath) : null,
    mac_address: firstMatch(xml, /<mac address='([^']+)'/),
    bridge: firstMatch(xml, /<source bridge='([^']+)'/),
    spice_port: spicePort > 0 ? spicePort : null,
    state: await domainState(name)
  }
}

/** Inventario completo del host, listo para adoptar. */
async function inventory () {
  const names = await listDomainNames()
  const [domains, macToIp] = await Promise.all([
    Promise.all(names.map(describeDomain)),
    neighborsByMac()
  ])
  return domains.map(d => ({ ...d, observed_ip: d.mac_address ? macToIp.get(d.mac_address) || null : null }))
}

/**
 * Recursos TOTALES del hipervisor: cuantos hilos de CPU y cuanta RAM tiene.
 *
 * Sale de `virsh nodeinfo` y no de `os.cpus()` / `os.totalmem()` porque el
 * hipervisor no tiene por que ser esta maquina: `config.infra.libvirtUri` puede
 * apuntar a otro host, y ahi Node contestaria por el equipo equivocado. Es la
 * misma razon por la que todo este archivo pasa por `virsh` y no por `/proc`.
 *
 * Ojo con el parseo: `nodeinfo` tiene TRES lineas que terminan en `(s):`
 * -- `CPU(s)`, `CPU socket(s)` y `NUMA cell(s)`--, asi que el patron va anclado
 * al principio de linea. Sin anclar, "CPU socket(s): 1" contesta 1 hilo.
 *
 * `CPU(s)` son hilos, no nucleos: en este host son 32 = 16 nucleos x 2 hilos.
 * Es el numero correcto para comparar contra los vCPU de las VMs, que tambien
 * son hilos.
 */
async function nodeInfo () {
  const out = await run('virsh', ['-c', config.infra.libvirtUri, 'nodeinfo'])
  const cpus = Number(firstMatch(out, /^CPU\(s\):\s+(\d+)/m) || 0)
  const memKib = Number(firstMatch(out, /^Memory size:\s+(\d+)\s*KiB/m) || 0)
  if (!cpus || !memKib) throw new Error('No se pudo leer `virsh nodeinfo`: el host no informo CPU o memoria')
  return { vcpus: cpus, memory_mb: Math.floor(memKib / 1024) }
}

/**
 * Las interfaces del host con sus direcciones IPv4, para que la pantalla del
 * modo de operacion pueda OFRECERLAS en vez de pedir que se escriban a mano.
 *
 * Es la diferencia entre configurar el modo laboratorio en un minuto y no poder
 * configurarlo: los dos datos que hacen falta -- por que interfaz sale el host y
 * que direccion tiene en la LAN-- estan en `ip -j addr`, y quien administra el
 * panel desde el navegador no necesariamente tiene una terminal abierta al lado.
 * Un nombre de interfaz mal tipeado no falla al guardar, falla despues: el
 * `masquerade` queda acotado a una interfaz que no existe y las VMs se quedan
 * sin internet sin que nada lo relacione con este formulario.
 *
 * `-j` (JSON) y no el texto de siempre: el formato de `ip addr` a secas cambia
 * entre versiones de iproute2 y parsearlo es exactamente el tipo de regex que se
 * rompe en el proximo host. Si el `ip` del sistema no soporta `-j`, se devuelve
 * lista vacia y el formulario cae a un campo de texto libre -- perder la ayuda
 * no puede impedir configurar el panel.
 *
 * Se ignoran `lo` y las interfaces sin IPv4: no son candidatas a nada de lo que
 * pregunta esa pantalla.
 */
async function ipv4Interfaces () {
  let parsed
  try {
    parsed = JSON.parse(await run('ip', ['-j', '-4', 'addr', 'show']))
  } catch {
    return []
  }
  if (!Array.isArray(parsed)) return []

  return parsed
    .filter((link) => link && link.ifname && link.ifname !== 'lo')
    .map((link) => ({
      name: link.ifname,
      up: link.operstate === 'UP' || link.operstate === 'UNKNOWN',
      addresses: (link.addr_info || [])
        .filter((a) => a.family === 'inet' && a.local)
        .map((a) => ({ address: a.local, prefix_len: a.prefixlen }))
    }))
    .filter((link) => link.addresses.length > 0)
}

/** True si existe una interfaz de red con ese nombre en el host (bridge activado con `ifup`). */
async function linkExists (name) {
  try {
    await run('ip', ['link', 'show', name])
    return true
  } catch {
    return false
  }
}

/**
 * A que IPv4 resuelve un nombre HOY, o `[]` si no resuelve.
 *
 * Es para DECIRLE al operador a donde apunta el nombre que acaba de cargar, no
 * para decidir nada: un DDNS recien creado no resuelve todavia, y rechazarlo
 * obligaria a configurar el panel en un orden que no siempre se puede. Por eso
 * devuelve lista vacia en vez de tirar -- el llamador arma un aviso, nunca un
 * error.
 *
 * El timeout es corto y propio: `dns.resolve4` sin el se queda esperando al
 * resolver del sistema, y esto corre adentro del PUT que guarda el modo de
 * operacion. Que guardar la configuracion de red tarde diez segundos porque un
 * DNS no contesta seria peor que no dar el dato.
 */
const TIMEOUT_DNS_MS = 3000

async function resolveIpv4 (nombre) {
  if (!nombre) return []
  // Una IP literal no se consulta: `resolve4` sobre "192.168.1.50" falla con
  // ENOTFOUND y el aviso diria que no resuelve, sobre algo que no necesita
  // resolverse.
  if (net.isIPv4(nombre)) return [nombre]

  try {
    return await Promise.race([
      dns.resolve4(nombre),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_DNS_MS))
    ])
  } catch {
    return []
  }
}

/**
 * ¿Hay alguien usando esta direccion en la LAN?
 *
 * Se usa antes de cargar una direccion de la red de casa al pool. Si el router
 * ya se la dio a un celular y el panel la entrega igual, se rompe el celular --
 * y el sintoma, internet que va y viene en un aparato, no se parece en nada a su
 * causa. Es la clase de error que hay que atajar en el alta o no se ataja nunca.
 *
 * COMO: un ping que casi seguro no va a ser contestado, y despues la tabla de
 * vecinos. Lo que importa no es la respuesta ICMP -- un aparato puede tenerla
 * apagada-- sino que el ping FUERZA una consulta ARP, y a esa contesta todo lo
 * que este en la red. Si quedo un `lladdr`, hay alguien.
 *
 * Va con `ping` + `ip neigh` y no con `arping`, que seria la herramienta obvia:
 * `arping` no viene instalado y agregar un paquete al instalador por una sola
 * comprobacion no lo paga. Los dos que se usan aca ya son dependencias.
 *
 * Las direcciones que el host YA TIENE no aparecen: nadie hace ARP por si mismo.
 * Por eso el llamador cruza ademas contra `ipv4Interfaces()`.
 *
 * Si no se puede probar -- sin interfaz, `ip` que no soporta `-j`-- devuelve
 * `{ ocupada: false, indeterminado: true }`. El llamador decide: hoy deja pasar
 * con un aviso, porque negar el alta por no haber podido preguntar dejaria el
 * pool inadministrable en un host donde la sonda no funciona.
 */
async function arpProbe (ip, iface) {
  if (!net.isIPv4(ip) || !iface) return { ocupada: false, indeterminado: true }

  // El ping falla casi siempre y no se mira: solo esta para que salga el ARP.
  await run('ping', ['-c', '1', '-W', '1', '-I', iface, ip]).catch(() => null)

  let vecinos
  try {
    vecinos = JSON.parse(await run('ip', ['-j', 'neigh', 'show', ip, 'dev', iface]))
  } catch {
    return { ocupada: false, indeterminado: true }
  }
  if (!Array.isArray(vecinos)) return { ocupada: false, indeterminado: true }

  // `INCOMPLETE` sin `lladdr` es exactamente "pregunte y no contesto nadie", o
  // sea libre. La presencia de `lladdr` es la unica senal de que hay alguien.
  const conMac = vecinos.find((v) => v && v.lladdr)
  return conMac
    ? { ocupada: true, lladdr: conMac.lladdr, indeterminado: false }
    : { ocupada: false, indeterminado: false }
}

module.exports = {
  domainState,
  parseDomainList,
  domainStates,
  domainStatesCached,
  diskSizeGb,
  describeDomain,
  inventory,
  nodeInfo,
  ipv4Interfaces,
  linkExists,
  resolveIpv4,
  arpProbe
}
