'use strict'

const db = require('../db/knex')
const billing = require('./billing')
const cotizables = require('./cotizables')
const { HORAS_POR_UNIDAD } = require('../utils/schemas')

/**
 * El motor de presupuestos.
 *
 * Dos mitades bien separadas, como en `billing.js`:
 *
 *   `preparar()`  toca la base (planes, precios, saldo) y devuelve todo lo que
 *                 hace falta para calcular.
 *   `cotizar()`   PURA Y SÍNCRONA. Sin base, sin reloj, sin permisos. Es la que
 *                 se puede probar con números a mano, y es la que se prueba.
 *
 * ------------------------------------------------------------------------
 * TODO SALE DE LA TARIFA HORARIA
 * ------------------------------------------------------------------------
 *
 * La tarifa siempre está escrita por hora -- así la guardan `vms.hourly_rate` y
 * `vpn_networks.hourly_rate`, y así la cobra `settleVm`-- y el período no es más
 * que un multiplicador. Eso hace que la IP pública no necesite ningún caso
 * especial: `billing.rateFor` ya la mete adentro de la tarifa horaria, así que
 * multiplicar por las horas del período la prorratea sola.
 *
 * La red VPN tampoco: se cobra POR RED, así que su ítem aporta su tarifa una
 * sola vez sin importar a cuántas máquinas alcance. Es el error fácil de este
 * módulo -- cobrarla una vez por cada VM enlazada-- y por eso está dicho también
 * en `cotizables.js`.
 *
 * ------------------------------------------------------------------------
 * EL REDONDEO
 * ------------------------------------------------------------------------
 *
 * Igual que `billing.record`: cada tarifa de línea se redondea a 6 decimales UNA
 * vez, y los totales suman valores ya redondeados. Nunca a mitad de camino. La
 * presentación con dos decimales es del frontend y del PDF, no de acá.
 */

/** 6 decimales, la escala de todo el dinero del panel. */
function r6 (n) {
  return Number(Number(n).toFixed(6))
}

/** Las horas que abarca el período pedido. */
function horasDe (unit, count) {
  const porUnidad = HORAS_POR_UNIDAD[unit]
  if (!porUnidad) throw new Error(`unidad de período desconocida: ${unit}`)
  return porUnidad * count
}

/**
 * Trae de la base todo lo que el cálculo necesita, y nada más.
 *
 * Los planes se traen TODOS de una y se indexan por id en vez de consultarlos
 * uno por ítem: un presupuesto con diez máquinas serían diez consultas para leer
 * una tabla de cuatro filas.
 */
async function preparar (payload, { userId, trx = db } = {}) {
  // El saldo y el consumo salen de UNA sola llamada: `getSummary` ya devuelve
  // los dos, y es además la misma cifra que el panel muestra en la barra
  // superior. Pedirlos por separado abriría la puerta a que el presupuesto diga
  // un saldo y el tablero otro.
  const [settings, planes, resumen] = await Promise.all([
    billing.getSettings(trx),
    trx('plans').select('*'),
    userId ? billing.getSummary(userId) : Promise.resolve(null)
  ])

  return {
    settings,
    planesPorId: new Map(planes.map((p) => [Number(p.id), p])),
    balance: Number(resumen?.balance) || 0,
    suspendBelow: Number(settings.suspend_below) || 0,
    // El consumo que el usuario YA tiene andando. No entra en el total del
    // presupuesto -- eso sería cobrarle dos veces lo mismo-- pero sí en la cifra
    // honesta de cuánto le va a hacer falta cargar.
    burnActual: Number(resumen?.hourly_burn) || 0
  }
}

/**
 * Resuelve cada ítem contra el catálogo. Async porque `resolver()` de un
 * cotizable puede necesitar la base; hoy ninguno la necesita porque los planes
 * ya vienen indexados, pero la interfaz lo permite a propósito.
 */
async function resolverItems (items, ctx) {
  const salida = []
  for (const item of items) {
    const cot = cotizables.get(item.kind)
    if (!cot) {
      salida.push({ item, cot: null, resuelto: null, error: { key: 'errors.quotes.unknownKind', vars: { kind: item.kind } } })
      continue
    }
    const parsed = cot.configSchema.safeParse(item.config || {})
    if (!parsed.success) {
      const primero = parsed.error.issues[0]
      salida.push({ item, cot, resuelto: null, error: { key: primero?.message || 'errors.quotes.badConfig', vars: { ref: item.ref } } })
      continue
    }
    const resuelto = await cot.resolver(parsed.data, ctx)
    if (resuelto && resuelto.error) {
      salida.push({ item, cot, resuelto: null, error: resuelto.error })
      continue
    }
    salida.push({ item, cot, config: parsed.data, resuelto, error: null })
  }
  return salida
}

/**
 * El informe completo. **Pura**: mismos argumentos, mismo resultado, siempre.
 *
 * Devuelve `valid: false` con los problemas adentro en vez de lanzar. El preview
 * tiene que poder mostrar el informe CON el error marcado mientras el usuario lo
 * arregla; un 400 le borraría la pantalla en la mitad de armarla. Quien decide
 * que un presupuesto inválido no se guarda es la ruta, no el motor.
 */
function cotizar (payload, { settings, resueltos, balance, suspendBelow, burnActual = 0 }) {
  const periodHours = horasDe(payload.period_unit, payload.period_count)

  // Los enlaces, indexados por `ref` en las dos direcciones. Se arman antes de
  // validar porque cada cotizable necesita ver sus vecinos.
  const porRef = new Map(resueltos.map((x) => [x.item.ref, x]))
  const entrantes = new Map()
  const salientes = new Map()
  for (const l of payload.links || []) {
    if (!porRef.has(l.source_ref) || !porRef.has(l.target_ref)) continue
    if (!salientes.has(l.source_ref)) salientes.set(l.source_ref, [])
    if (!entrantes.has(l.target_ref)) entrantes.set(l.target_ref, [])
    salientes.get(l.source_ref).push(l)
    entrantes.get(l.target_ref).push(l)
  }

  const problemas = []
  const avisos = []
  const items = []
  let hourlyTotal = 0

  for (const x of resueltos) {
    const { item, cot, resuelto, error } = x
    const label = item.label || item.ref

    if (error) {
      problemas.push({ ...error, ref: item.ref })
      items.push({
        ref: item.ref, kind: item.kind, label, quantity: item.quantity,
        unit_hourly: 0, hourly: 0, period_total: 0,
        describe: null, lines: [], links: { in: [], out: [] },
        problems: [error]
      })
      continue
    }

    const { hourly: unitHourly, lines } = cot.tarifa(resuelto, settings)
    const unit = r6(unitHourly)
    const hourly = r6(unit * item.quantity)

    const misEntrantes = entrantes.get(item.ref) || []
    const misSalientes = salientes.get(item.ref) || []

    // Cada cotizable declara su propia coherencia. El motor no sabe qué es una
    // red ni qué es una máquina: solo junta lo que cada uno reporta.
    const propios = cot.validar
      ? cot.validar({ config: x.config, resuelto, entrantes: misEntrantes, salientes: misSalientes, label })
      : []
    // Los del `vm` son bloqueantes; los del `vpn_network` son avisos. La
    // distinción la hace la clave: `problem.*` frena, `warning.*` informa.
    const propiosProblemas = propios.filter((p) => p.key.includes('.problem.'))
    const propiosAvisos = propios.filter((p) => !p.key.includes('.problem.'))
    problemas.push(...propiosProblemas.map((p) => ({ ...p, ref: item.ref })))
    avisos.push(...propiosAvisos.map((p) => ({ ...p, ref: item.ref })))

    hourlyTotal += hourly

    const conRef = (l, cual) => ({
      relation: l.relation,
      ref: cual === 'in' ? l.source_ref : l.target_ref,
      label: porRef.get(cual === 'in' ? l.source_ref : l.target_ref)?.item.label || (cual === 'in' ? l.source_ref : l.target_ref)
    })

    items.push({
      ref: item.ref,
      kind: item.kind,
      label,
      quantity: item.quantity,
      unit_hourly: unit,
      hourly,
      period_total: r6(hourly * periodHours),
      describe: cot.describe(resuelto),
      lines: lines.map((l) => ({
        key: l.key,
        labelKey: l.labelKey,
        vars: l.vars || {},
        // Las sublíneas son de UNA unidad; se multiplican por la cantidad para
        // que el desglose sume el total de la línea y no una fracción de él.
        hourly: r6(l.hourly * item.quantity),
        period_total: r6(l.hourly * item.quantity * periodHours)
      })),
      links: {
        in: misEntrantes.map((l) => conRef(l, 'in')),
        out: misSalientes.map((l) => conRef(l, 'out'))
      },
      problems: propiosProblemas
    })
  }

  hourlyTotal = r6(hourlyTotal)
  const periodTotal = r6(hourlyTotal * periodHours)

  // ------------------------------------------------------------------------
  // Cuántos créditos hay que cargar
  // ------------------------------------------------------------------------
  //
  // `suspend_below` NO es plata disponible: al llegar ahí el panel suspende las
  // VMs y las redes. Restarlo es lo que hace que la cifra sea la que EVITA la
  // suspensión, y no la que la provoca justo al final del período. Es la misma
  // noción de "usable" con la que `billing.getSummary` calcula el `runway`.
  const usable = balance - suspendBelow
  const required = Math.max(0, r6(periodTotal - usable))
  // Y el número honesto: un usuario con tres VMs andando no puede destinar todo
  // su saldo a esta canasta. Va aparte y no en lugar del anterior, porque lo que
  // el usuario pidió cotizar es la canasta.
  const requiredConGasto = Math.max(0, r6(periodTotal + burnActual * periodHours - usable))

  return {
    period: { unit: payload.period_unit, count: payload.period_count, hours: periodHours },
    items,
    totals: {
      hourly: hourlyTotal,
      period_total: periodTotal,
      // "El precio en los otros períodos": la MISMA canasta expresada en cada
      // cadencia. Responde "¿y si lo dejo un año?" sin rehacer la cotización.
      equivalencias: Object.fromEntries(
        Object.entries(HORAS_POR_UNIDAD).map(([u, h]) => [u, r6(hourlyTotal * h)])
      )
    },
    credits: {
      // El nombre de la moneda y su posición salen SIEMPRE de los ajustes
      // vigentes, aunque el resto del presupuesto esté congelado. No es una
      // excepción a la regla del snapshot: `currency` es una etiqueta libre que
      // nombra la misma unidad interna de crédito, así que renombrarla de
      // «créditos» a «$» no re-denomina nada — 305 créditos siguen siendo 305.
      // Congelarla sólo lograría que los presupuestos viejos mostraran un
      // nombre que ya no existe en el panel.
      currency: settings.currency,
      currency_position: settings.currency_position || 'suffix',
      balance: r6(balance),
      suspend_below: r6(suspendBelow),
      usable: r6(usable),
      required,
      required_with_current_burn: requiredConGasto,
      hourly_burn_actual: r6(burnActual),
      // Cuánto duraría el saldo de hoy pagando esta canasta. `null` cuando no
      // hay consumo: el panel lo muestra como ∞ en vez de inventar un número.
      covered_hours: hourlyTotal > 0 ? Math.max(0, usable / hourlyTotal) : null
    },
    problems: problemas,
    warnings: avisos,
    valid: problemas.length === 0
  }
}

/**
 * Los permisos que exige un payload, ya juntados. La ruta corta con esto ANTES
 * de calcular nada: no tiene sentido cotizar algo que no se va a poder pedir.
 */
function permisosQueExige (resueltos) {
  const necesarios = new Set()
  for (const { item, cot, config } of resueltos) {
    if (!cot) continue
    for (const p of cot.permisos(config || item.config || {})) necesarios.add(p)
  }
  return [...necesarios]
}

module.exports = { preparar, resolverItems, cotizar, permisosQueExige, horasDe, r6 }
