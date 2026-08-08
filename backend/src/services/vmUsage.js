'use strict'

const libvirtDomain = require('./libvirtDomain')
const guestAgent = require('./guestAgent')

/**
 * Consumo REAL de una VM: cuanto de lo que tiene asignado esta usando ahora.
 *
 * Dos fuentes, no tres:
 *
 *  - **Estado, CPU y RAM en un solo `virsh domstats --state --cpu-total
 *    --balloon`.** Antes eran tres procesos: un `domstate` para saber si estaba
 *    encendida, un `domstats --cpu-total` para la CPU y un `dommemstat` para la
 *    RAM. Los tres le preguntan lo mismo al mismo libvirt, y `domstats` los
 *    responde juntos -- `balloon.unused` y `balloon.available` son exactamente
 *    los `unused` y `available` de `dommemstat`. Cada `virsh` es un fork+exec
 *    que abre su propia conexion al socket de libvirtd, asi que fusionarlos no
 *    es cosmetico: el panel pide esto cada cinco segundos por pestana abierta.
 *  - **Disco: `guest-get-fsinfo` del guest agent.** Es el unico que sabe cuanto
 *    hay escrito adentro: el qcow2 del host no sirve -- crece con lo que se
 *    escribio alguna vez, no con lo que esta ocupado ahora.
 *
 * El tiempo de CPU es acumulado, asi que el porcentaje sale de la DIFERENCIA
 * entre dos lecturas y este modulo recuerda la anterior.
 *
 * Todas las metricas degradan a `null` por separado. Una VM apagada, sin guest
 * agent o recien arrancada tiene que devolver "no se sabe" en la metrica que
 * falte y el dato real en las otras, nunca un cero que se lea como "no consume
 * nada".
 */

/**
 * Ultima lectura de CPU por VM, para poder derivar el porcentaje.
 *
 * En memoria y no en la base a proposito: es un dato de vida util de segundos,
 * escribirlo cada 5 s por VM seria ruido puro en el disco. Se pierde al
 * reiniciar el backend y lo unico que pasa es que la primera lectura de cada VM
 * devuelve `null` en CPU.
 */
const ultimaCpu = new Map()

/**
 * VMs a las que ya se les pidio habilitar el periodo de estadisticas del globo.
 *
 * Sin esto, un huesped sin driver de balloon -- o con el servicio de invitado
 * caido -- nunca publica estadisticas, asi que cada sondeo volvia a lanzar un
 * `virsh dommemstat --period`: un proceso extra cada 5 segundos, para siempre,
 * por cada VM en ese estado. Se intenta una sola vez por arranque del backend.
 */
const periodoPedido = new Set()

/**
 * El disco, cacheado. Es la lectura mas cara de las tres: viaja por
 * virtio-serial hasta el agente del huesped, con `--timeout 5` encima. Y mide
 * algo que no se mueve en cinco segundos -- un disco que se llena lo hace en
 * horas. De doce consultas por minuto a una.
 */
const DISCO_TTL_MS = 60_000
const discoCache = new Map()

/**
 * La respuesta entera, por unos segundos.
 *
 * Dos pestanas abiertas sobre la misma VM -- o el detalle y la ventana de
 * consola -- duplicaban todos los procesos. La ventana es corta a proposito: lo
 * unico que tiene que absorber es la superposicion, no volver viejo el dato.
 */
const RESPUESTA_TTL_MS = 2_000
const respuestaCache = new Map()

/** Milisegundos en un nanosegundo, para no repetir el 1e6 suelto. */
const NS_POR_MS = 1e6

function parseVirshPairs (salida, separador) {
  const datos = new Map()
  for (const linea of salida.split('\n')) {
    const limpia = linea.trim()
    if (!limpia) continue
    const corte = limpia.indexOf(separador)
    if (corte === -1) continue
    datos.set(limpia.slice(0, corte).trim(), limpia.slice(corte + 1).trim())
  }
  return datos
}

/**
 * Porcentaje de CPU sobre las vCPUs asignadas.
 *
 * `cpu.time` es tiempo acumulado de TODAS las vCPUs juntas, asi que el techo no
 * es el tiempo transcurrido sino `transcurrido x vcpus`: sin dividir por eso,
 * una VM de 8 vCPUs al 100% marcaria 800%.
 */
function cpuUsage (name, vcpus, stats) {
  if (!stats) {
    ultimaCpu.delete(name)
    return null
  }

  const nsAhora = Number(stats.get('cpu.time'))
  if (!Number.isFinite(nsAhora)) return null

  const ahora = Date.now()
  const previa = ultimaCpu.get(name)
  ultimaCpu.set(name, { ns: nsAhora, at: ahora })

  // Primera lectura desde que arranco el backend: no hay contra que restar.
  if (!previa) return null

  const msTranscurridos = ahora - previa.at
  // Dos lecturas en el mismo instante darian una division por cero, y un
  // contador que retrocede significa que la VM se reinicio: en los dos casos se
  // descarta la muestra en vez de inventar un numero.
  if (msTranscurridos <= 0 || nsAhora < previa.ns) return null

  const usadoNs = nsAhora - previa.ns
  const disponibleNs = msTranscurridos * NS_POR_MS * Math.max(1, vcpus)
  const porcentaje = Math.min(100, (usadoNs / disponibleNs) * 100)

  return {
    percent: Number(porcentaje.toFixed(1)),
    // En unidades de vCPU, que es lo que hace comparable el numero con el
    // tamaño de la VM: "1.2 de 8 vCPUs" se entiende mejor que "15%".
    used_vcpus: Number(((porcentaje / 100) * vcpus).toFixed(2)),
    total_vcpus: vcpus
  }
}

/**
 * Memoria usada adentro del huesped, por virtio-balloon.
 *
 * `available` es lo que ve el huesped y `unused` lo que le sobra, asi que lo
 * usado es la resta. NO se usa `actual` (la memoria que el host le dio) porque
 * esa es la asignada, no la consumida.
 *
 * Windows no publica estas estadisticas hasta que se le habilita el periodo de
 * recoleccion, y libvirt no lo hace solo. Se lo habilita al vuelo la primera vez
 * que se pide el consumo: la lectura de ese momento sale `null` y la siguiente
 * ya trae datos.
 */
function memoryUsage (name, memoryMb, stats) {
  if (!stats) return null

  const disponibleKib = Number(stats.get('balloon.available'))
  const libreKib = Number(stats.get('balloon.unused'))

  if (!Number.isFinite(disponibleKib) || !Number.isFinite(libreKib)) {
    // Sin periodo de stats el comando devuelve casi nada. Habilitarlo es
    // inocuo y reversible (`--period 0`): solo le pide al globo que reporte.
    // Una sola vez por VM: si despues de eso sigue sin publicar, es que no hay
    // driver de balloon y reintentar cada 5 s no lo va a hacer aparecer.
    // Sin esperarlo: la lectura de ESTE momento va a salir `null` igual, y
    // encadenarla solo le suma latencia a la respuesta.
    if (!periodoPedido.has(name)) {
      periodoPedido.add(name)
      libvirtDomain.runVirsh(['dommemstat', name, '--period', '5', '--live']).catch(() => {})
    }
    return null
  }

  const usadoMb = Math.max(0, Math.round((disponibleKib - libreKib) / 1024))
  const totalMb = Math.round(disponibleKib / 1024) || memoryMb

  return {
    percent: totalMb > 0 ? Number(((usadoMb / totalMb) * 100).toFixed(1)) : 0,
    used_mb: usadoMb,
    // El total que ve el huesped, no el asignado: siempre es un poco menor
    // (firmware, reservas del kernel) y mostrar el asignado haria que el
    // porcentaje no cerrara con los MB de al lado.
    total_mb: totalMb
  }
}

/**
 * Disco ocupado adentro del huesped, sumando sus sistemas de archivos reales.
 *
 * No se mira el qcow2 del host: un disco disperso crece con todo lo que se
 * escribio ALGUNA VEZ y nunca se achica al borrar, asi que reportaria ocupado
 * lo que el usuario ya libero.
 */
async function diskUsage (name, diskGb) {
  let respuesta
  try {
    respuesta = await guestAgent.command(name, { execute: 'guest-get-fsinfo' })
  } catch {
    return null
  }

  const sistemas = Array.isArray(respuesta) ? respuesta : []
  if (!sistemas.length) return null

  let usadoBytes = 0
  let totalBytes = 0
  // Por dispositivo y no por punto de montaje: un mismo sistema de archivos
  // montado dos veces (bind mounts, subvolumenes) contaria doble su tamaño.
  const vistos = new Set()

  for (const fs of sistemas) {
    const total = Number(fs['total-bytes'])
    const usado = Number(fs['used-bytes'])
    if (!Number.isFinite(total) || !Number.isFinite(usado) || total <= 0) continue
    // Los pseudo-sistemas (tmpfs, devtmpfs, overlay) no ocupan disco: sumarlos
    // inventaria gigas que no existen.
    if (['tmpfs', 'devtmpfs', 'overlay', 'squashfs', 'ramfs'].includes(fs.type)) continue
    const clave = fs.name || fs.mountpoint
    if (vistos.has(clave)) continue
    vistos.add(clave)
    usadoBytes += usado
    totalBytes += total
  }

  if (totalBytes <= 0) return null

  const gib = 1024 ** 3
  return {
    percent: Number(((usadoBytes / totalBytes) * 100).toFixed(1)),
    used_gb: Number((usadoBytes / gib).toFixed(1)),
    total_gb: Number((totalBytes / gib).toFixed(1)),
    // El disco que el panel le vendio, para poder avisar cuando el huesped no
    // extendio la particion y esta usando menos de lo que paga.
    allocated_gb: diskGb
  }
}

/**
 * Estado + CPU + RAM de un dominio, en un solo proceso.
 *
 * `state.state === 1` es VIR_DOMAIN_RUNNING. Un dominio apagado o inexistente
 * devuelve el bloque vacio o falla, y en los dos casos se responde `null`.
 */
async function readDomStats (name) {
  try {
    const salida = await libvirtDomain.runVirsh(['domstats', name, '--state', '--cpu-total', '--balloon'])
    return parseVirshPairs(salida, '=')
  } catch {
    return null
  }
}

/** El disco, con su cache de un minuto. */
async function diskUsageCached (name, diskGb) {
  const hit = discoCache.get(name)
  if (hit && hit.expiresAt > Date.now()) return hit.valor

  const valor = await diskUsage(name, diskGb).catch(() => null)
  discoCache.set(name, { valor, expiresAt: Date.now() + DISCO_TTL_MS })
  return valor
}

/**
 * Consumo de una VM.
 *
 * Antes eran cuatro procesos externos por consulta y el panel la repite cada
 * cinco segundos: 2.880 procesos por hora por pestana abierta. Ahora es uno
 * -- `domstats`-- mas el guest agent una vez por minuto, y nada durante dos
 * segundos despues de cada respuesta.
 */
async function forVm (vm) {
  const cacheado = respuestaCache.get(vm.id)
  if (cacheado && cacheado.expiresAt > Date.now()) return cacheado.valor

  const stats = await readDomStats(vm.name)
  const encendida = stats ? stats.get('state.state') === '1' : false

  let valor
  if (!encendida) {
    // Apagada: nada que medir, y el disco cacheado se descarta para que al
    // encenderla no muestre la foto de la sesion anterior.
    discoCache.delete(vm.name)
    ultimaCpu.delete(vm.name)
    valor = { running: false, cpu: null, memory: null, disk: null }
  } else {
    valor = {
      running: true,
      cpu: cpuUsage(vm.name, vm.vcpus, stats),
      memory: memoryUsage(vm.name, vm.memory_mb, stats),
      disk: await diskUsageCached(vm.name, vm.disk_gb)
    }
  }

  respuestaCache.set(vm.id, { valor, expiresAt: Date.now() + RESPUESTA_TTL_MS })
  return valor
}

module.exports = { forVm, cpuUsage, memoryUsage, diskUsage }
