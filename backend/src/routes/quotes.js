'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const { authenticate, authorize, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const audit = require('../middleware/audit')
const { ok, created, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch, UNIDADES_DE_PERIODO } = require('../utils/schemas')
const { ApiError } = require('../utils/errors')
const { resolveLocale } = require('../i18n')
const billing = require('../services/billing')
const quoting = require('../services/quoting')
const cotizables = require('../services/cotizables')
const quotePdf = require('../services/quotePdf')

/**
 * Presupuestos.
 *
 * Ver el encabezado de la migración `..._presupuestos` para el porqué del modelo
 * de datos, y `services/cotizables.js` para el registro de conceptos.
 *
 * ------------------------------------------------------------------------
 * LOS ÍTEMS DE UN PRESUPUESTO GUARDADO NO SE EDITAN
 * ------------------------------------------------------------------------
 *
 * `PATCH` sólo toca el título y las notas. Cambiar las líneas de un documento
 * que quizás ya se entregó haría que el PDF que el cliente tiene y lo que el
 * panel muestra bajo el mismo número dejaran de coincidir. Para cambiar la
 * canasta se duplica: el frontend lee el presupuesto, precarga el simulador y
 * postea uno nuevo -- con los precios de HOY, que además es la única forma
 * sensata de "actualizar" una cotización vieja. Por eso no hay endpoint de
 * duplicado: es el mismo `POST /quotes` con otro cuerpo.
 *
 * ------------------------------------------------------------------------
 * `/preview` SIEMPRE DEVUELVE 200
 * ------------------------------------------------------------------------
 *
 * Aunque el presupuesto tenga problemas. El simulador tiene que poder mostrar el
 * informe CON el error marcado mientras el usuario lo arregla; un 400 le borra
 * la pantalla en la mitad de armarla. Quien rechaza un presupuesto inválido es
 * `POST /quotes`, que es donde importa.
 */

const router = express.Router()
router.use(authenticate)

const VER = ['quotes.read.own', 'quotes.read.all']
const ADMINISTRAR = ['quotes.manage.own', 'quotes.manage.all']

const itemSchema = z.object({
  ref: z.string().trim().regex(/^[A-Za-z0-9_-]{1,32}$/, 'Referencia inválida'),
  kind: z.string().trim().min(1).max(32),
  label: z.string().trim().max(120).optional(),
  quantity: z.coerce.number().int().min(1).max(100).default(1),
  // El sobre nada más: el contenido lo valida el esquema del propio cotizable,
  // que es lo que permite que esta ruta no nombre ningún concepto.
  config: z.record(z.string(), z.unknown()).default({})
})

const linkSchema = z.object({
  source_ref: z.string().trim().max(32),
  target_ref: z.string().trim().max(32),
  relation: z.string().trim().max(32)
})

const quoteSchema = z.object({
  title: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(2000).optional(),
  period_unit: z.enum(UNIDADES_DE_PERIODO),
  // Tope real: un presupuesto a mil años no es un presupuesto, es un
  // desbordamiento esperando. `decimal(14,6)` lo aguanta, la tabla no lo merece.
  period_count: z.coerce.number().int().min(1).max(1000),
  items: z.array(itemSchema).min(1).max(50),
  links: z.array(linkSchema).max(200).default([])
}).superRefine((v, ctx) => {
  // Los mensajes van SIN variables a propósito: `validate` traduce una clave del
  // catálogo pero sus parámetros salen del issue de zod (min/max/campo), no de
  // quien la lanza. Con un `{ref}` adentro, el texto saldría con la llave sin
  // reemplazar. La referencia concreta va en `path`, que es lo que el panel usa
  // para colgar el error del campo correcto.
  const vistas = new Set()
  for (const [i, it] of v.items.entries()) {
    if (vistas.has(it.ref)) {
      ctx.addIssue({ code: 'custom', path: ['items', i, 'ref'], message: 'errors.quotes.duplicatedRef' })
    }
    vistas.add(it.ref)
  }
  for (const [i, l] of v.links.entries()) {
    if (l.source_ref === l.target_ref) {
      ctx.addIssue({ code: 'custom', path: ['links', i], message: 'errors.quotes.selfLink' })
    }
    for (const ref of [l.source_ref, l.target_ref]) {
      if (!vistas.has(ref)) {
        ctx.addIssue({ code: 'custom', path: ['links', i], message: 'errors.quotes.linkToNowhere' })
      }
    }
  }
})

const listQuerySchema = z.object({
  user_id: z.coerce.number().int().min(1).optional(),
  q: z.string().trim().max(64).optional()
}).merge(paginationSchema)

const patchSchema = nonEmptyPatch(z.object({
  title: z.string().trim().max(120).optional(),
  // La cadena vacía borra: es lo que manda un textarea que el usuario limpió, y
  // guardarla como '' dejaría una nota en blanco en vez de ninguna nota.
  notes: z.union([z.literal('').transform(() => null), z.string().trim().max(2000)]).optional()
}))

// ---------------------------------------------------------------------------

/** El presupuesto con sus ítems y enlaces, o 404. */
async function cargar (id, trx = db) {
  const quote = await trx('quotes').where({ id }).first()
  if (!quote) throw ApiError.notFoundKey('errors.quotes.notFound', { id })
  const items = await trx('quote_items').where({ quote_id: id }).orderBy([{ column: 'sort_order' }, { column: 'id' }])
  const links = await trx('quote_item_links').where({ quote_id: id })
  return { quote, items, links }
}

/** El mismo criterio de `vpn.js`: `.own` sobre lo propio, `.all` sobre lo ajeno. */
function assertAcceso (user, ownerId, permisoPropio, permisoTodos) {
  if (hasPermission(user, permisoTodos)) return
  if (Number(ownerId) === Number(user.id) && hasPermission(user, permisoPropio)) return
  throw ApiError.forbidden()
}

/**
 * Rearma el payload de un presupuesto guardado.
 *
 * Es lo que hace que "duplicar y editar" no necesite endpoint: se lee, se
 * devuelve tal cual entró, y el simulador lo vuelve a postear.
 */
function payloadDe ({ quote, items, links }) {
  const refPorId = new Map(items.map((i) => [i.id, i.ref]))
  return {
    title: quote.title || undefined,
    notes: quote.notes || undefined,
    period_unit: quote.period_unit,
    period_count: Number(quote.period_count),
    items: items.map((i) => ({
      ref: i.ref,
      kind: i.kind,
      label: i.label || undefined,
      quantity: Number(i.quantity),
      config: JSON.parse(i.config || '{}')
    })),
    links: links
      .map((l) => ({
        source_ref: refPorId.get(l.source_item_id),
        target_ref: refPorId.get(l.target_item_id),
        relation: l.relation
      }))
      .filter((l) => l.source_ref && l.target_ref)
  }
}

/**
 * El informe de un presupuesto GUARDADO, armado con lo que quedó congelado en
 * las filas y NO recalculando contra los precios de hoy.
 *
 * Es la razón de ser de `pricing_snapshot`: reabrir un presupuesto dentro de un
 * año tiene que dar exactamente el mismo papel que se entregó.
 */
function informeGuardado ({ quote, items, links }, settings) {
  const refPorId = new Map(items.map((i) => [i.id, i.ref]))
  const labelPorRef = new Map(items.map((i) => [i.ref, i.label || i.ref]))
  const periodHours = Number(quote.period_hours)
  const hourly = Number(quote.hourly_total)

  const enlaces = links
    .map((l) => ({ source: refPorId.get(l.source_item_id), target: refPorId.get(l.target_item_id), relation: l.relation }))
    .filter((l) => l.source && l.target)

  return {
    period: { unit: quote.period_unit, count: Number(quote.period_count), hours: periodHours },
    items: items.map((i) => {
      const breakdown = JSON.parse(i.breakdown || '{}')
      return {
        ref: i.ref,
        kind: i.kind,
        label: i.label || i.ref,
        quantity: Number(i.quantity),
        unit_hourly: Number(i.unit_hourly_rate),
        hourly: Number(i.hourly_rate),
        period_total: quoting.r6(Number(i.hourly_rate) * periodHours),
        describe: breakdown.describe || null,
        lines: (breakdown.lines || []).map((l) => ({ ...l, period_total: quoting.r6(l.hourly * periodHours) })),
        links: {
          in: enlaces.filter((l) => l.target === i.ref).map((l) => ({ relation: l.relation, ref: l.source, label: labelPorRef.get(l.source) })),
          out: enlaces.filter((l) => l.source === i.ref).map((l) => ({ relation: l.relation, ref: l.target, label: labelPorRef.get(l.target) }))
        },
        problems: []
      }
    }),
    totals: {
      hourly,
      period_total: Number(quote.period_total),
      equivalencias: JSON.parse(quote.pricing_snapshot).equivalencias || {}
    },
    credits: {
      // Vigente, no congelada: ver el comentario de `quoting.cotizar`. El
      // presupuesto guarda `quotes.currency` como registro de cómo se llamaba
      // al emitirlo, pero lo que se muestra es cómo se llama hoy.
      currency: settings.currency,
      currency_position: settings.currency_position || 'suffix',
      balance: Number(quote.balance_at_quote),
      suspend_below: Number(quote.suspend_below_at_quote),
      usable: quoting.r6(Number(quote.balance_at_quote) - Number(quote.suspend_below_at_quote)),
      required: Number(quote.required_credits),
      required_with_current_burn: Number(quote.required_credits),
      hourly_burn_actual: 0,
      covered_hours: null
    },
    problems: [],
    warnings: [],
    valid: true
  }
}

function serializar ({ quote, items, links }, settings) {
  return {
    id: quote.id,
    number: quote.number,
    owner_user_id: quote.owner_user_id,
    title: quote.title,
    notes: quote.notes,
    period_unit: quote.period_unit,
    period_count: Number(quote.period_count),
    period_hours: Number(quote.period_hours),
    currency: settings.currency,
    currency_position: settings.currency_position || 'suffix',
    hourly_total: Number(quote.hourly_total),
    period_total: Number(quote.period_total),
    required_credits: Number(quote.required_credits),
    created_at: quote.created_at,
    updated_at: quote.updated_at,
    payload: payloadDe({ quote, items, links }),
    report: informeGuardado({ quote, items, links }, settings)
  }
}

/**
 * Cotiza un payload: resuelve, comprueba permisos y calcula.
 *
 * Los permisos se comprueban ANTES de calcular nada: no tiene sentido devolverle
 * a alguien el precio de algo que no va a poder pedir.
 */
async function cotizarPayload (payload, req) {
  const ctx = await quoting.preparar(payload, { userId: req.user.id })
  const resueltos = await quoting.resolverItems(payload.items, ctx)

  for (const permiso of quoting.permisosQueExige(resueltos)) {
    if (!hasPermission(req.user, permiso)) {
      throw ApiError.forbiddenKey('errors.quotes.customNeedsPermission')
    }
  }

  return { ctx, resueltos, report: quoting.cotizar(payload, { ...ctx, resueltos }) }
}

// ---------------------------------------------------------------------------

/**
 * Qué se puede cotizar, ya resuelto contra los permisos de quien pregunta.
 *
 * Se resuelve acá y no en el frontend para que la pantalla no replique la regla
 * de qué exige cada concepto, que es justo donde una copia se desincroniza.
 * Viene con los planes y los precios por unidad para que el simulador no tenga
 * que armar el catálogo con tres consultas.
 */
router.get('/catalog', authorize('quotes.create'), asyncHandler(async (req, res) => {
  // Sin `userId`: el catálogo no necesita el saldo, y pedirlo serían tres
  // consultas más por cada vez que el simulador abre el menú «Agregar».
  const ctx = await quoting.preparar({ items: [] }, {})
  const planes = [...ctx.planesPorId.values()]
    .filter((p) => p.enabled)
    .sort((a, b) => a.sort_order - b.sort_order || Number(a.price_per_hour) - Number(b.price_per_hour))

  return ok(res, {
    kinds: cotizables.catalogo((slug) => hasPermission(req.user, slug)),
    periods: UNIDADES_DE_PERIODO,
    plans: planes.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      vcpus: p.vcpus,
      memory_mb: p.memory_mb,
      disk_gb: p.disk_gb,
      price_per_hour: Number(p.price_per_hour),
      // Ya resuelta la herencia del global, igual que en `routes/plans.js`: el
      // frontend no tiene por qué replicar esa regla.
      effective_public_ip_price_per_hour: billing.publicIpRate(p, ctx.settings)
    })),
    settings: {
      currency: ctx.settings.currency,
      currency_position: ctx.settings.currency_position || 'suffix',
      price_per_vcpu_hour: Number(ctx.settings.price_per_vcpu_hour),
      price_per_gb_ram_hour: Number(ctx.settings.price_per_gb_ram_hour),
      price_per_gb_disk_hour: Number(ctx.settings.price_per_gb_disk_hour),
      price_per_public_ip_hour: Number(ctx.settings.price_per_public_ip_hour),
      price_per_vpn_network_hour: Number(ctx.settings.price_per_vpn_network_hour)
    }
  })
}))

router.post('/preview', authorize('quotes.create'), validate(quoteSchema), asyncHandler(async (req, res) => {
  const { report } = await cotizarPayload(req.body, req)
  return ok(res, report)
}))

router.post('/', authorize('quotes.create'), validate(quoteSchema), asyncHandler(async (req, res) => {
  const payload = req.body
  const { ctx, resueltos, report } = await cotizarPayload(payload, req)

  // Acá SÍ se rechaza: guardar un presupuesto con una máquina privada sin red
  // sería guardar un documento que promete algo que no se puede usar.
  if (!report.valid) {
    throw ApiError.badRequestKey('errors.quotes.hasProblems', null, { problems: report.problems })
  }

  // El snapshot: la fila de precios usada, más las equivalencias ya calculadas.
  // Todo lo que hace falta para reimprimir este papel dentro de un año.
  const snapshot = {
    settings: {
      currency: ctx.settings.currency,
      currency_position: ctx.settings.currency_position || 'suffix',
      price_per_vcpu_hour: Number(ctx.settings.price_per_vcpu_hour),
      price_per_gb_ram_hour: Number(ctx.settings.price_per_gb_ram_hour),
      price_per_gb_disk_hour: Number(ctx.settings.price_per_gb_disk_hour),
      price_per_public_ip_hour: Number(ctx.settings.price_per_public_ip_hour),
      price_per_vpn_network_hour: Number(ctx.settings.price_per_vpn_network_hour),
      suspend_below: Number(ctx.settings.suspend_below)
    },
    planes: Object.fromEntries(
      resueltos
        .filter((x) => x.resuelto && x.resuelto.plan)
        .map((x) => [x.resuelto.plan.id, { name: x.resuelto.plan.name, price_per_hour: Number(x.resuelto.plan.price_per_hour) }])
    ),
    equivalencias: report.totals.equivalencias
  }

  let id
  await db.transaction(async (trx) => {
    ;[id] = await trx('quotes').insert({
      // Provisorio: el número definitivo se deriva del id, que recién existe
      // después del insert. Único para no chocar con el índice mientras tanto.
      number: `tmp-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      owner_user_id: req.user.id,
      created_by_user_id: req.user.id,
      title: payload.title || null,
      notes: payload.notes || null,
      period_unit: payload.period_unit,
      period_count: payload.period_count,
      period_hours: report.period.hours,
      currency: ctx.settings.currency,
      hourly_total: report.totals.hourly,
      period_total: report.totals.period_total,
      balance_at_quote: ctx.balance,
      suspend_below_at_quote: ctx.suspendBelow,
      required_credits: report.credits.required,
      pricing_snapshot: JSON.stringify(snapshot)
    })

    const año = new Date().getFullYear()
    await trx('quotes').where({ id }).update({ number: `P-${año}-${String(id).padStart(6, '0')}` })

    const idPorRef = new Map()
    let orden = 0
    for (const linea of report.items) {
      const original = payload.items.find((i) => i.ref === linea.ref)
      const [itemId] = await trx('quote_items').insert({
        quote_id: id,
        ref: linea.ref,
        kind: linea.kind,
        label: original.label || null,
        quantity: linea.quantity,
        config: JSON.stringify(original.config || {}),
        unit_hourly_rate: linea.unit_hourly,
        hourly_rate: linea.hourly,
        // Claves de i18n y variables, nunca texto: si guardara «Cómputo del plan
        // Básico», el PDF en inglés diría eso mismo.
        breakdown: JSON.stringify({ describe: linea.describe, lines: linea.lines.map(({ period_total: _pt, ...l }) => l) }),
        sort_order: orden++
      })
      idPorRef.set(linea.ref, itemId)
    }

    const enlaces = (payload.links || [])
      .filter((l) => idPorRef.has(l.source_ref) && idPorRef.has(l.target_ref))
      .map((l) => ({
        quote_id: id,
        source_item_id: idPorRef.get(l.source_ref),
        target_item_id: idPorRef.get(l.target_ref),
        relation: l.relation
      }))
    if (enlaces.length) await trx('quote_item_links').insert(enlaces)
  })

  const completo = await cargar(id)
  await audit.record(req, {
    action: 'quote.create',
    targetType: 'quote',
    targetId: id,
    details: { number: completo.quote.number, items: completo.items.length, period_total: report.totals.period_total }
  })
  return created(res, serializar(completo, ctx.settings))
}))

router.get('/', authorizeAny(...VER), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const { page, limit, offset } = pagination(q)
  const todos = hasPermission(req.user, 'quotes.read.all')

  const base = db('quotes')
    .leftJoin('users', 'users.id', 'quotes.owner_user_id')
    .modify((qb) => {
      if (!todos) qb.where('quotes.owner_user_id', req.user.id)
      // `user_id` se ignora sin `.all`: sin eso, filtrar por otro usuario
      // devolvería una lista vacía en vez de la propia, que confunde más.
      else if (q.user_id) qb.where('quotes.owner_user_id', q.user_id)
      if (q.q) {
        qb.where((w) => w
          .where('quotes.number', 'like', `%${q.q}%`)
          .orWhere('quotes.title', 'like', `%${q.q}%`)
          .orWhere('users.email', 'like', `%${q.q}%`))
      }
    })

  const [{ total }] = await base.clone().clearSelect().count({ total: 'quotes.id' })
  const rows = await base
    .select('quotes.*', { owner_email: 'users.email', owner_name: 'users.full_name' })
    .orderBy('quotes.id', 'desc')
    .limit(limit).offset(offset)

  const settings = await billing.getSettings()
  return ok(res, rows.map((r) => ({
    id: r.id,
    number: r.number,
    owner_user_id: r.owner_user_id,
    owner_email: r.owner_email,
    owner_name: r.owner_name,
    title: r.title,
    period_unit: r.period_unit,
    period_count: Number(r.period_count),
    currency: settings.currency,
    currency_position: settings.currency_position || 'suffix',
    hourly_total: Number(r.hourly_total),
    period_total: Number(r.period_total),
    required_credits: Number(r.required_credits),
    created_at: r.created_at
  })), pageMeta({ page, limit }, Number(total)))
}))

router.get('/:id', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const completo = await cargar(Number(req.params.id))
  assertAcceso(req.user, completo.quote.owner_user_id, 'quotes.read.own', 'quotes.read.all')
  return ok(res, serializar(completo, await billing.getSettings()))
}))

router.patch('/:id', authorizeAny(...ADMINISTRAR), validate(patchSchema), asyncHandler(async (req, res) => {
  const completo = await cargar(Number(req.params.id))
  assertAcceso(req.user, completo.quote.owner_user_id, 'quotes.manage.own', 'quotes.manage.all')

  await db('quotes').where({ id: completo.quote.id }).update({ ...req.body, updated_at: db.fn.now() })
  await audit.record(req, { action: 'quote.update', targetType: 'quote', targetId: completo.quote.id, details: req.body })
  return ok(res, serializar(await cargar(completo.quote.id), await billing.getSettings()))
}))

router.delete('/:id', authorizeAny(...ADMINISTRAR), asyncHandler(async (req, res) => {
  const completo = await cargar(Number(req.params.id))
  assertAcceso(req.user, completo.quote.owner_user_id, 'quotes.manage.own', 'quotes.manage.all')

  // Los ítems y los enlaces se van solos: FK en CASCADE.
  await db('quotes').where({ id: completo.quote.id }).del()
  await audit.record(req, { action: 'quote.delete', targetType: 'quote', targetId: completo.quote.id, details: { number: completo.quote.number } })
  return noContent(res)
}))

router.get('/:id/pdf', authorizeAny(...VER), asyncHandler(async (req, res) => {
  const completo = await cargar(Number(req.params.id))
  assertAcceso(req.user, completo.quote.owner_user_id, 'quotes.read.own', 'quotes.read.all')

  const dueño = await db('users').where({ id: completo.quote.owner_user_id }).select('email', 'full_name').first()
  const app = await db('app_settings').where({ id: 1 }).first()
  const settings = await billing.getSettings()

  const pdf = await quotePdf.build({
    quote: completo.quote,
    report: informeGuardado(completo, settings),
    owner: dueño || {},
    panelName: app?.panel_name || 'VPS Control Panel',
    supportEmail: app?.support_email || null,
    // El idioma del PEDIDO, no el del dueño: quien baja el PDF puede ser un
    // administrador mirando el presupuesto de otro, y el papel tiene que salir
    // en el idioma en el que está mirando el panel.
    locale: resolveLocale(req)
  })

  await audit.record(req, { action: 'quote.pdf', targetType: 'quote', targetId: completo.quote.id, details: { number: completo.quote.number } })

  // Los mismos encabezados que el adjunto de soporte: `attachment` (el navegador
  // no lo abre como documento en el origen de la API), sin sniffing y sin caché,
  // que son datos comerciales de un cliente.
  res.set('Content-Type', 'application/pdf')
  res.set('Content-Disposition', `attachment; filename="presupuesto-${completo.quote.number}.pdf"`)
  res.set('Content-Length', String(pdf.length))
  res.set('X-Content-Type-Options', 'nosniff')
  res.set('Cache-Control', 'private, no-store')
  return res.send(pdf)
}))

module.exports = router
