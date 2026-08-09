'use strict'

const fs = require('node:fs')
const db = require('../db/knex')
const config = require('../config')
const hostInventory = require('./hostInventory')
const { ApiError } = require('../utils/errors')

/**
 * Cuanto hierro queda libre en el host, y si un pedido entra.
 *
 * ------------------------------------------------------------------------
 * LAS TRES PREGUNTAS SON DISTINTAS Y VAN SEPARADAS
 * ------------------------------------------------------------------------
 *
 * El modulo esta partido en cuatro funciones que se podrian haber escrito como
 * una sola, y la separacion es el punto:
 *
 *  - `recursosDelHost()` habla con `virsh` y con el filesystem. Es lenta, falla
 *    por motivos externos y no se puede testear sin un hipervisor.
 *  - `comprometido()` habla con la base.
 *  - `evaluar()` **no habla con nadie**: es aritmetica pura sobre tres objetos.
 *    Ahi vive toda la decision, y por eso es la unica que tiene test.
 *  - `assertCabe()` las junta y lanza.
 *
 * Es la misma forma que tiene `vpnAllocator.capacityForNetwork`, y por la misma
 * razon: una regla de negocio metida adentro de una llamada a `virsh` no se
 * puede probar, y una que no se puede probar es una que nadie revisa.
 *
 * ------------------------------------------------------------------------
 * EL DISCO SE MIDE DOS VECES
 * ------------------------------------------------------------------------
 *
 * `disk_gb` es lo PROMETIDO. Los qcow2 se clonan con backing file
 * (`diskImage.cloneFromTemplate`), asi que lo ocupado hoy es una fraccion de
 * eso y sube solo, sin que nadie cree nada, a medida que los huespedes
 * escriben.
 *
 * Entonces `max_disk_gb` contesta "¿puedo seguir prometiendo?" y
 * `min_free_disk_gb` contesta "¿queda lugar de verdad?". Un host puede fallar
 * cualquiera de las dos con la otra en verde: prometido al tope y vacio recien
 * instalado, o prometido a la mitad y lleno porque los huespedes crecieron.
 * Por eso se comprueban las dos y por eso el motivo del rechazo las distingue.
 *
 * ------------------------------------------------------------------------
 * SE CUENTAN TODAS LAS VMs
 * ------------------------------------------------------------------------
 *
 * La suma no filtra por `managed`, ni por `billing_exempt`, ni por estado. Una
 * VM adoptada ocupa el mismo hierro que una creada por el panel, una exenta de
 * facturacion tambien, y una apagada tiene el disco reservado igual. Filtrar
 * cualquiera de esas seria contar de menos justo donde el error es invisible:
 * el numero seguiria cerrando en la pantalla y el host se quedaria sin lugar.
 */

/**
 * Cache corto de los recursos del host, con el mismo criterio que
 * `billing.getSettings`: es un dato que practicamente no cambia -- la RAM del
 * servidor no se mueve-- y consultarlo cuesta un `virsh` y un `statfs` por
 * llamada. El TTL igual es corto porque el espacio libre SI se mueve, y de eso
 * depende una de las guardas.
 */
const HOST_TTL_MS = 30_000
let hostCache = null

/**
 * Techo absoluto de sobresuscripcion de CPU, por encima del tope configurado.
 *
 * La RAM y el disco se acotan contra el hierro fisico porque venderlos de mas
 * rompe: sin swap, la RAM sobrevendida termina en el OOM killer, y el disco
 * sobrevendido en un filesystem lleno. La CPU no -- se reparte en el tiempo, y
 * agotarla degrada--, asi que ahi el tope configurado SI puede pasar de 32.
 *
 * Pero "puede pasar" no es "sin limite": 4 hilos de VM por hilo real es el
 * punto donde el reparto deja de ser lento y empieza a ser inutilizable.
 * Existe para que un error de tipeo en la pantalla de ajustes -- un 480 en vez
 * de 48-- no se convierta en un host que acepta todo.
 */
const MAX_SOBRESUSCRIPCION_CPU = 4

async function recursosDelHost () {
  if (hostCache && hostCache.expiresAt > Date.now()) return hostCache.datos

  const { vcpus, memory_mb: memoryMb } = await hostInventory.nodeInfo()

  // `statfs` del directorio de los discos y no del `/` a secas: si algun dia
  // IMAGES_PATH se monta en otro volumen, la pregunta correcta sigue siendo
  // cuanto queda DONDE van los qcow2.
  const st = fs.statfsSync(config.infra.imagesPath)
  const gib = 1024 ** 3

  const datos = {
    vcpus,
    memory_mb: memoryMb,
    // `bavail` y no `bfree`: los bloques reservados para root no son espacio
    // que un qcow2 vaya a poder usar, y contarlos promete lugar que no hay.
    disk_free_gb: Math.floor((st.bavail * st.bsize) / gib),
    disk_total_gb: Math.floor((st.blocks * st.bsize) / gib)
  }

  hostCache = { datos, expiresAt: Date.now() + HOST_TTL_MS }
  return datos
}

/** La usa el test y cualquier cambio que quiera ver el efecto en el acto. */
function invalidarCacheDelHost () {
  hostCache = null
}

/**
 * Los topes configurados. Dentro de una transaccion se lee de la base con
 * `forUpdate`, que es lo que serializa dos altas simultaneas: la segunda espera
 * a que la primera confirme y recien ahi suma. Sin eso las dos leen el mismo
 * total y las dos pasan -- el mismo problema que resuelve el `forUpdate` del
 * pool de IPs en `vmProvisioning`.
 */
async function topes (trx = db, { bloquear = false } = {}) {
  const q = trx('capacity_settings').where({ id: 1 })
  if (bloquear && trx !== db) q.forUpdate()
  const row = await q.first()
  if (!row) throw new Error('Falta la fila 1 de capacity_settings (¿corrio la migracion?)')
  return {
    enabled: Boolean(row.enabled),
    max_vcpus: Number(row.max_vcpus),
    max_memory_mb: Number(row.max_memory_mb),
    max_disk_gb: Number(row.max_disk_gb),
    min_free_disk_gb: Number(row.min_free_disk_gb)
  }
}

/** Suma de lo prometido por TODAS las VMs. Ver el encabezado. */
async function comprometido (trx = db) {
  const row = await trx('vms')
    .sum({ vcpus: 'vcpus', memory_mb: 'memory_mb', disk_gb: 'disk_gb' })
    .count({ vms: 'id' })
    .first()

  return {
    vms: Number(row.vms || 0),
    vcpus: Number(row.vcpus || 0),
    memory_mb: Number(row.memory_mb || 0),
    disk_gb: Number(row.disk_gb || 0)
  }
}

/**
 * ¿Entra este pedido? Funcion PURA: no toca base ni host.
 *
 * `pedido` es el DELTA, no el total: en un alta es el tamaño de la VM nueva y
 * en una edicion es lo que crece. Un delta negativo -- achicar-- nunca puede
 * rechazarse, y sale gratis: si el pedido es <= 0 la resta da un disponible
 * mayor y la comparacion pasa sola. No hace falta un `if` para eso.
 *
 * Devuelve TODOS los motivos y no el primero: quien pide 64 vCPU y 500 GB de
 * RAM tiene que enterarse de las dos cosas de una, no descubrir la segunda
 * despues de corregir la primera.
 */
function evaluar (pedido, { topes: t, comprometido: c, host: h }) {
  if (!t.enabled) return { cabe: true, motivos: [] }

  const motivos = []

  // El tope configurado no puede prometer mas de lo que el host tiene. Si
  // alguien puso 900 GB de RAM en la pantalla, manda el hierro: el tope es un
  // limite ADICIONAL, nunca un permiso para pasarse.
  const limite = {
    vcpus: Math.min(t.max_vcpus, h.vcpus * MAX_SOBRESUSCRIPCION_CPU),
    memory_mb: Math.min(t.max_memory_mb, h.memory_mb),
    disk_gb: Math.min(t.max_disk_gb, h.disk_total_gb)
  }

  const revisar = (recurso, piden, usado, tope) => {
    const disponible = tope - usado
    if (piden > disponible) motivos.push({ recurso, piden, disponible: Math.max(0, disponible), tope })
  }

  revisar('vcpus', pedido.vcpus || 0, c.vcpus, limite.vcpus)
  revisar('memory_mb', pedido.memory_mb || 0, c.memory_mb, limite.memory_mb)
  revisar('disk_gb', pedido.disk_gb || 0, c.disk_gb, limite.disk_gb)

  // La segunda guarda del disco, y la unica que mira bytes reales. Un pedido de
  // 20 GB sobre un filesystem con 310 libres y un piso de 300 se rechaza aunque
  // lo prometido este lejisimos del tope: el thin provisioning ya converge.
  const libreDespues = h.disk_free_gb - (pedido.disk_gb || 0)
  if (libreDespues < t.min_free_disk_gb) {
    motivos.push({
      recurso: 'disk_free_gb',
      piden: pedido.disk_gb || 0,
      disponible: Math.max(0, h.disk_free_gb - t.min_free_disk_gb),
      tope: t.min_free_disk_gb
    })
  }

  return { cabe: motivos.length === 0, motivos }
}

/** Lo que necesita el asistente: cuanto queda de cada cosa, ya acotado por el host. */
function disponible ({ topes: t, comprometido: c, host: h }) {
  if (!t.enabled) {
    return { vcpus: h.vcpus * MAX_SOBRESUSCRIPCION_CPU, memory_mb: h.memory_mb, disk_gb: h.disk_free_gb }
  }
  return {
    vcpus: Math.max(0, Math.min(t.max_vcpus, h.vcpus * MAX_SOBRESUSCRIPCION_CPU) - c.vcpus),
    memory_mb: Math.max(0, Math.min(t.max_memory_mb, h.memory_mb) - c.memory_mb),
    disk_gb: Math.max(0, Math.min(
      Math.min(t.max_disk_gb, h.disk_total_gb) - c.disk_gb,
      h.disk_free_gb - t.min_free_disk_gb
    ))
  }
}

/** Estado completo, para el endpoint y la pantalla de administracion. */
async function estado (trx = db) {
  const [t, c, h] = await Promise.all([topes(trx), comprometido(trx), recursosDelHost()])
  return { topes: t, comprometido: c, host: h, disponible: disponible({ topes: t, comprometido: c, host: h }) }
}

const CLAVES = {
  vcpus: 'errors.capacity.vcpus',
  memory_mb: 'errors.capacity.memory',
  disk_gb: 'errors.capacity.disk',
  disk_free_gb: 'errors.capacity.diskFree'
}

/**
 * Lanza 409 si el pedido no entra. Va DENTRO de la transaccion del alta, al
 * lado de `billing.assertCanAfford`: son las dos condiciones para crear, y
 * ninguna de las dos sirve sin la otra.
 *
 * El mensaje nombra el recurso y los numeros. "No hay capacidad" a secas obliga
 * a quien lo recibe a abrir la base para saber que pasa.
 */
async function assertCabe (pedido, trx = db) {
  const [t, c, h] = await Promise.all([
    topes(trx, { bloquear: true }),
    comprometido(trx),
    recursosDelHost()
  ])

  const { cabe, motivos } = evaluar(pedido, { topes: t, comprometido: c, host: h })
  if (cabe) return true

  const m = motivos[0]
  throw ApiError.conflictKey(
    CLAVES[m.recurso],
    { piden: String(m.piden), disponible: String(m.disponible) },
    { capacity: motivos }
  )
}

module.exports = {
  recursosDelHost,
  invalidarCacheDelHost,
  topes,
  comprometido,
  evaluar,
  disponible,
  estado,
  assertCabe
}
