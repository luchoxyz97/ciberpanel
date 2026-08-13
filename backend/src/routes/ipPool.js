'use strict'

const net = require('node:net')
const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const hostRoute = require('../services/hostRoute')
const networkSettings = require('../services/networkSettings')
const networkEngine = require('../services/networkEngine')
const hostInventory = require('../services/hostInventory')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()
router.use(authenticate)

const ipv4 = z.string().refine(v => net.isIPv4(v), { message: 'Debe ser una IPv4 valida' })

const createSchema = z.object({
  ip_address: ipv4,
  prefix_len: z.number().int().min(1).max(32).default(32),
  gateway: ipv4.optional(),
  mtu: z.number().int().min(576).max(9000).optional(),
  status: z.enum(['free', 'reserved']).default('free'),
  notes: z.string().max(255).optional()
})

const updateSchema = nonEmptyPatch(z.object({
  gateway: ipv4.optional(),
  mtu: z.number().int().min(576).max(9000).optional(),
  // No se permite pasar a 'assigned' a mano: eso lo hace el alta de una VM.
  status: z.enum(['free', 'reserved']).optional(),
  notes: z.string().max(255).optional(),
  // "Usá ESTA para salir a internet". Ver el bloque del PATCH.
  nat_egress: z.boolean().optional()
}))

const listQuerySchema = z.object({
  status: z.enum(['free', 'assigned', 'reserved']).optional()
}).merge(paginationSchema)

router.get('/', authorize('ippool.read'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q, { defaultLimit: 50 })

  const filtered = () => {
    const query = db('ip_pool')
    if (q.status) query.where({ status: q.status })
    return query
  }

  const [{ total }] = await filtered().count({ total: 'id' })
  const rows = await filtered()
    .leftJoin('vms', 'vms.id', 'ip_pool.assigned_vm_id')
    .select('ip_pool.*', 'vms.name as vm_name')
    // Ordenar por valor numerico: las IPs son /32 sueltas, no un rango contiguo.
    .orderByRaw('INET_ATON(ip_pool.ip_address)')
    .limit(page.limit).offset(page.offset)

  const [{ free }] = await db('ip_pool').where({ status: 'free' }).count({ free: 'id' })

  // Cual de todas es la salida a internet de las VMs en NAT compartida. Sale de
  // `network_bridges` y no de una columna de `ip_pool` a proposito: la fuente de
  // verdad es el bridge -- es su regla de SNAT-- y duplicarla acá seria abrir la
  // puerta a que las dos se contradigan. Un `nat_egress` calculado no puede
  // desincronizarse de nada.
  const salidas = new Set(await db('network_bridges')
    .where({ mode: 'nat_shared', enabled: true })
    .whereNotNull('nat_gateway_ip')
    .pluck('nat_gateway_ip'))

  return ok(
    res,
    rows.map(r => ({ ...r, nat_egress: salidas.has(r.ip_address) })),
    { ...pageMeta(page, Number(total)), free: Number(free) }
  )
}))

/**
 * PROVEEDOR: la direccion llega por el tunel y se rutea al bridge `wanip`.
 *
 * El aviso nombra las dos lineas de `wg0.conf` porque ese archivo se administra
 * a mano: repone al levantar el tunel la IP publica del panel, la tabla de
 * ruteo 100 y la salida a internet de todas las VMs, y que el backend lo
 * reescriba es un riesgo que no paga lo que ahorra.
 */
async function aplicarEnProveedor (ip) {
  const bridge = config.infra.bridge
  const lineas = [
    `PostUp = ip route add ${ip}/32 dev ${bridge} || true`,
    `PreDown = ip route del ${ip}/32 dev ${bridge} || true`
  ].join('\n')

  try {
    await hostRoute.addRoute(ip, bridge)
    return {
      warning: 'La ruta quedo aplicada en caliente, pero NO sobrevive a un reinicio del tunel. ' +
        `Agrega estas dos lineas en /etc/wireguard/wg0.conf:\n${lineas}`
    }
  } catch (err) {
    return {
      warning: `No se pudo aplicar la ruta en caliente (${err.message}): la IP todavia no es alcanzable. ` +
        `Aplicala con "ip route add ${ip}/32 dev ${bridge}" y agrega estas dos lineas ` +
        `en /etc/wireguard/wg0.conf para que persista:\n${lineas}`
    }
  }
}

/**
 * LABORATORIO: la direccion es de la red de casa y el host tiene que TOMARLA.
 *
 * No una ruta: en una LAN no hay nadie aguas arriba que anuncie esa direccion,
 * asi que si el host no la tiene puesta nadie contesta su ARP y el paquete no
 * llega nunca. Ver el encabezado de `services/hostRoute.js`.
 *
 * El aviso dice las dos cosas que el panel no puede hacer por su cuenta y que,
 * sin hacerlas, rompen en distinto momento: persistirla (se pierde en el proximo
 * reboot) y sacar el rango del DHCP del router (el dia que se la de a otro
 * aparato, chocan).
 */
async function aplicarEnLaboratorio (ip, iface) {
  const persistir = `Para que sobreviva a un reinicio, agregala a la configuracion de red del servidor ` +
    `(por ejemplo "up ip addr add ${ip}/32 dev ${iface} || true" en /etc/network/interfaces.d/).`
  const dhcp = 'Y acordate de dejar esta direccion FUERA del rango que reparte por DHCP el router de tu ' +
    'red: si se la da a otro aparato, los dos dejan de andar bien.'

  try {
    await hostRoute.addLocalAddress(ip, iface)
    return { warning: `${ip} ya esta puesta en ${iface} y el servidor responde por ella. ${persistir} ${dhcp}` }
  } catch (err) {
    return {
      warning: `No se pudo poner ${ip} en ${iface} (${err.message}): todavia no se llega a ella. ` +
        `Aplicala con "ip addr add ${ip}/32 dev ${iface}". ${persistir} ${dhcp}`
    }
  }
}

router.post('/', authorize('ippool.write'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body
  const perfil = await networkSettings.getPerfilDeRed()

  if (await db('ip_pool').where({ ip_address: body.ip_address }).first()) {
    throw ApiError.conflict(`La IP ${body.ip_address} ya esta en el pool`)
  }

  // --- Laboratorio: que no se la estemos robando a nadie ----------------------
  //
  // La direccion sale de la red de CASA, donde hay un router repartiendo por
  // DHCP y aparatos que el panel no conoce. Si el router ya se la dio a un
  // celular y el panel la entrega igual, se rompe el celular -- y el sintoma,
  // internet que va y viene en un aparato, no se parece en nada a su causa. Es
  // la clase de error que se ataja en el alta o no se ataja nunca.
  //
  // El chequeo es un ARP, no un ping: lo que importa no es si el aparato
  // contesta ICMP -- puede tenerlo apagado-- sino si contesta que la direccion
  // es suya. Ver `hostInventory.arpProbe`.
  if (perfil.laboratorio) {
    if (!perfil.uplinkInterface) {
      throw ApiError.badRequest(
        'Este panel está en modo laboratorio pero todavía no tiene cargada la interfaz por la que sale ' +
        'a internet. Sin eso no se puede saber en qué red vive esta dirección ni ponerla en el servidor. ' +
        'Cargala en Administración → Ajustes → Modo de operación.'
      )
    }
    const propias = (await hostInventory.ipv4Interfaces()).flatMap((i) => i.addresses.map((a) => a.address))
    if (propias.includes(body.ip_address)) {
      throw ApiError.conflict(
        `La dirección ${body.ip_address} ya es del propio servidor. Entregársela a una VM dejaría al ` +
        'panel sin la suya: elegí otra.'
      )
    }
    const sonda = await hostInventory.arpProbe(body.ip_address, perfil.uplinkInterface)
    if (sonda.ocupada) {
      throw ApiError.conflict(
        `Ya hay un equipo usando ${body.ip_address} en tu red (MAC ${sonda.lladdr}). Entregársela a una ` +
        'VM le rompería la conexión a ese equipo, con un síntoma que no se parece en nada a su causa. ' +
        'Elegí una dirección libre, y reservá el rango que le des al panel FUERA del DHCP de tu router.'
      )
    }
  }

  const [id] = await db('ip_pool').insert({
    ...body,
    gateway: body.gateway || config.infra.gateway,
    mtu: body.mtu || config.infra.mtu
  })

  await audit.record(req, { action: 'ippool.create', targetType: 'ip', targetId: id, details: body })

  // --- El efecto sobre el host, que es distinto en cada modo ------------------
  //
  // Vale para toda IP del pool, este o no asignada a una VM -- por eso se aplica
  // aca y no en el alta/baja de una VM (ver services/vmProvisioning.js).
  //
  // Se aplica SOLO en caliente y el panel NO persiste nada, en los dos modos:
  // ni `wg0.conf` ni `/etc/network/interfaces` se tocan desde el backend (mismo
  // criterio que scripts/import-ips.js). Por eso el alta AVISA SIEMPRE, no solo
  // cuando falla: sin la linea equivalente en el archivo que corresponda, la
  // direccion anda hasta el proximo reboot y despues desaparece sin que nada lo
  // registre, que es el peor final posible.
  const { warning } = perfil.laboratorio
    ? await aplicarEnLaboratorio(body.ip_address, perfil.uplinkInterface)
    : await aplicarEnProveedor(body.ip_address)

  return created(res, { ...(await db('ip_pool').where({ id }).first()), warning })
}))

router.patch('/:id', authorize('ippool.write'), validate(updateSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('ip_pool').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la IP ${id} en el pool`)

  if (req.body.status && current.status === 'assigned') {
    throw ApiError.conflict(`La IP ${current.ip_address} esta asignada a una VM: liberala desde la VM`)
  }

  const { nat_egress: natEgress, ...columnas } = req.body

  /**
   * ELEGIR CON QUE DIRECCION SALEN A INTERNET LAS VMs EN NAT COMPARTIDA.
   *
   * Esa direccion vive en `network_bridges.nat_gateway_ip` y hasta ahora solo se
   * podia tocar en la pantalla de bridges, como un campo de TEXTO LIBRE sin
   * ninguna comprobacion contra el pool. Escribir ahi una IP asignada a una VM,
   * o una que no es de este servidor, dejaba a TODAS las maquinas NAT sin
   * internet en el proximo sync -- sin un solo error en ninguna pantalla, porque
   * el ruleset es valido: el SNAT traduce a una direccion que no vuelve.
   *
   * Marcarla desde el pool es lo mismo pero al reves: se elige entre las
   * direcciones que el panel ya sabe que son suyas, y el estado de cada una dice
   * si se puede.
   *
   * Tres efectos, en una transaccion:
   *   1. El bridge NAT pasa a salir por esta direccion.
   *   2. Esta IP queda `reserved`: si siguiera libre, el asignador se la daria a
   *      la proxima VM que pidiera una publica y habria dos cosas reclamando la
   *      misma direccion.
   *   3. La ANTERIOR vuelve a `free`, porque su unico motivo para estar apartada
   *      era este. Se comprueba que siga sin usarse antes de soltarla.
   */
  let avisoEgress = null
  if (natEgress !== undefined) {
    const bridge = await db('network_bridges')
      .where({ mode: 'nat_shared', enabled: true })
      .orderBy('is_default', 'desc').orderBy('id')
      .first()

    if (!bridge) {
      throw ApiError.badRequest('No hay ningun bridge de NAT compartida habilitado al cual asignarle una IP de salida')
    }

    // Desmarcar dejaria al bridge SIN direccion de salida, y un bridge NAT sin
    // `nat_gateway_ip` no emite regla de SNAT: las VMs se quedan sin internet.
    // La forma de cambiarla es marcar OTRA, que ademas suelta esta sola.
    if (natEgress === false) {
      throw ApiError.badRequest(
        'Para cambiar la IP de salida hay que marcar otra, no desmarcar esta: sin direccion de salida ' +
        'las maquinas en NAT compartida se quedan sin internet.'
      )
    }

    if (current.status === 'assigned') {
      throw ApiError.conflict(
        `La IP ${current.ip_address} esta asignada a una VM: no puede ser ademas la salida compartida de todas las demas`
      )
    }

    const anterior = bridge.nat_gateway_ip

    await db.transaction(async (trx) => {
      await trx('network_bridges').where({ id: bridge.id })
        .update({ nat_gateway_ip: current.ip_address, updated_at: trx.fn.now() })

      await trx('ip_pool').where({ id }).update({
        status: 'reserved',
        notes: columnas.notes ?? `nat_shared_gateway: salida NAT compartida del bridge ${bridge.name}`,
        updated_at: trx.fn.now()
      })

      if (anterior && anterior !== current.ip_address) {
        // Solo se suelta si sigue apartada. Si alguien la puso `assigned` o la
        // reservo por otro motivo, tocarla seria pisar una decision ajena.
        const soltadas = await trx('ip_pool')
          .where({ ip_address: anterior, status: 'reserved' })
          .update({ status: 'free', notes: 'Fue la salida NAT compartida', updated_at: trx.fn.now() })
        if (!soltadas) avisoEgress = `La direccion anterior (${anterior}) no quedo libre: revisá su estado en el pool.`
      }
    })

    // El SNAT es una regla del ruleset: sin esto el cambio no rige hasta el
    // proximo sync por otro motivo, y la pantalla diria que ya esta aplicado.
    await networkEngine.syncAllRules()

    await audit.record(req, {
      action: 'ippool.nat_egress',
      targetType: 'ip',
      targetId: id,
      details: { ip_address: current.ip_address, bridge: bridge.name, anterior: anterior || null }
    })
  }

  if (Object.keys(columnas).length) {
    await db('ip_pool').where({ id }).update({ ...columnas, updated_at: db.fn.now() })
    await audit.record(req, { action: 'ippool.update', targetType: 'ip', targetId: id, details: columnas })
  }

  const fila = await db('ip_pool').where({ id }).first()
  return ok(res, avisoEgress ? { ...fila, warning: avisoEgress } : fila)
}))

router.delete('/:id', authorize('ippool.write'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const current = await db('ip_pool').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la IP ${id} en el pool`)
  if (current.status === 'assigned') {
    throw ApiError.conflict(`La IP ${current.ip_address} esta asignada a una VM y no se puede quitar del pool`)
  }

  await db('ip_pool').where({ id }).del()
  // Se quita en caliente, con la operacion inversa a la del alta segun el modo:
  // una ruta en proveedor, la direccion de la interfaz en laboratorio.
  //
  // La contraparte persistida -- si alguien la agrego a `wg0.conf` o a la
  // configuracion de red -- queda a mano: esta respuesta es 204 y cambiarla a
  // 200 con cuerpo seria un cambio de contrato por un aviso menor. Lo que quede
  // sobrando repone algo hacia una direccion que ya no se le asigna a nadie.
  //
  // Los dos van con `.catch(() => {})`: la fila YA se borro, y fallar aca
  // dejaria el pool y el host discrepando con un 500 que no dice cual de los dos
  // quedo bien.
  const perfil = await networkSettings.getPerfilDeRed()
  if (perfil.laboratorio && perfil.uplinkInterface) {
    await hostRoute.delLocalAddress(current.ip_address, perfil.uplinkInterface).catch(() => {})
  } else if (!perfil.laboratorio) {
    await hostRoute.delRoute(current.ip_address, config.infra.bridge).catch(() => {})
  }
  await audit.record(req, { action: 'ippool.delete', targetType: 'ip', targetId: id, details: { ip_address: current.ip_address } })
  return noContent(res)
}))

module.exports = router
