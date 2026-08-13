'use strict'

const net = require('node:net')
const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const hostRoute = require('../services/hostRoute')
const networkSettings = require('../services/networkSettings')
const networkEngine = require('../services/networkEngine')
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

router.post('/', authorize('ippool.write'), validate(createSchema), asyncHandler(async (req, res) => {
  // En modo laboratorio el pool no se administra, y el freno va en las tres
  // escrituras y no solo en el alta: no es que "no haga falta", es que cada una
  // tiene un efecto sobre el HOST que ahi no existe. Esta escribe una ruta /32
  // hacia el bridge `wanip`, que en un hipervisor de casa no esta; el DELETE
  // borra esa misma ruta; y el PATCH cambia el gateway y el MTU de direcciones
  // que ningun ruleset va a emitir. Dejarlas pasar produciria filas y rutas que
  // el panel muestra y que no gobiernan nada.
  //
  // La LECTURA queda abierta a proposito: quien alterno de modo tiene que poder
  // ver que sus direcciones siguen guardadas.
  await networkSettings.assertPoolAdministrable()

  const body = req.body

  if (await db('ip_pool').where({ ip_address: body.ip_address }).first()) {
    throw ApiError.conflict(`La IP ${body.ip_address} ya esta en el pool`)
  }

  const [id] = await db('ip_pool').insert({
    ...body,
    gateway: body.gateway || config.infra.gateway,
    mtu: body.mtu || config.infra.mtu
  })

  await audit.record(req, { action: 'ippool.create', targetType: 'ip', targetId: id, details: body })

  // La ruta /32 es propia del POOL (vale para toda IP del pool, este o no
  // asignada a una VM), no de una VM en particular -por eso se aplica aca y no
  // en el alta/baja de una VM (ver services/vmProvisioning.js).
  //
  // Se aplica SOLO en caliente, y el panel NO persiste nada: `wg0.conf` se
  // administra a mano (mismo criterio que scripts/import-ips.js). Ese archivo
  // repone al levantar el tunel la IP publica del panel, la tabla de ruteo 100
  // y la salida a internet de todas las VMs; que el backend lo reescriba es un
  // riesgo que no paga lo que ahorra.
  //
  // Por eso el alta AVISA SIEMPRE, no solo cuando falla: sin las dos lineas en
  // `wg0.conf` la IP anda hasta el proximo reboot y despues desaparece sin que
  // nada lo registre, que es el peor final posible.
  const bridge = config.infra.bridge
  const lineas = [
    `PostUp = ip route add ${body.ip_address}/32 dev ${bridge} || true`,
    `PreDown = ip route del ${body.ip_address}/32 dev ${bridge} || true`
  ].join('\n')

  let warning
  try {
    await hostRoute.addRoute(body.ip_address, bridge)
    warning = `La ruta quedo aplicada en caliente, pero NO sobrevive a un reinicio del tunel. ` +
      `Agrega estas dos lineas en /etc/wireguard/wg0.conf:\n${lineas}`
  } catch (err) {
    warning = `No se pudo aplicar la ruta en caliente (${err.message}): la IP todavia no es alcanzable. ` +
      `Aplicala con "ip route add ${body.ip_address}/32 dev ${bridge}" y agrega estas dos lineas ` +
      `en /etc/wireguard/wg0.conf para que persista:\n${lineas}`
  }

  return created(res, { ...(await db('ip_pool').where({ id }).first()), warning })
}))

router.patch('/:id', authorize('ippool.write'), validate(updateSchema), asyncHandler(async (req, res) => {
  await networkSettings.assertPoolAdministrable()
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
  await networkSettings.assertPoolAdministrable()
  const id = Number(req.params.id)
  const current = await db('ip_pool').where({ id }).first()
  if (!current) throw ApiError.notFound(`No existe la IP ${id} en el pool`)
  if (current.status === 'assigned') {
    throw ApiError.conflict(`La IP ${current.ip_address} esta asignada a una VM y no se puede quitar del pool`)
  }

  await db('ip_pool').where({ id }).del()
  // Se quita en caliente. La contraparte en `wg0.conf` -si alguien la agrego al
  // dar de alta la IP- queda a mano: esta respuesta es 204 y cambiarla a 200 con
  // cuerpo seria un cambio de contrato por un aviso menor. Una linea sobrante
  // solo repone una ruta hacia una IP que ya no se le asigna a nadie, y lleva
  // `|| true`, asi que no rompe el levantado del tunel.
  await hostRoute.delRoute(current.ip_address, config.infra.bridge).catch(() => {})
  await audit.record(req, { action: 'ippool.delete', targetType: 'ip', targetId: id, details: { ip_address: current.ip_address } })
  return noContent(res)
}))

module.exports = router
