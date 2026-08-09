'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const quoting = require('../src/services/quoting')
const cotizables = require('../src/services/cotizables')
const { HORAS_MES } = require('../src/utils/schemas')

/**
 * El motor de presupuestos.
 *
 * `cotizar()` es pura y sincrona a proposito -- sin base, sin reloj, sin
 * permisos-- y esto es lo que esa decision compra: poder verificar los numeros a
 * mano contra la aritmetica que uno hace en un papel.
 *
 * Lo que se cuida aca es UNA cosa por encima de las demas: **que la tarifa que
 * cotiza el panel sea exactamente la que despues va a cobrar.** Un presupuesto
 * que no coincide con la factura es peor que no tener presupuesto.
 */

// Precios inventados pero redondos, para que las cuentas se puedan seguir a ojo.
const SETTINGS = {
  currency: 'créditos',
  suspend_below: 0,
  price_per_vcpu_hour: 0.01,
  price_per_gb_ram_hour: 0.02,
  price_per_gb_disk_hour: 0.001,
  price_per_public_ip_hour: 0.1,
  price_per_vpn_network_hour: 0.05
}

const PLAN = {
  id: 1,
  name: 'Estándar',
  vcpus: 2,
  memory_mb: 4096,
  disk_gb: 40,
  price_per_hour: 1,
  // NULL = "este plan no opina, segui al global". No es lo mismo que 0.
  price_per_public_ip_hour: null,
  enabled: true
}

const CTX_BASE = {
  settings: SETTINGS,
  planesPorId: new Map([[1, PLAN]]),
  balance: 0,
  suspendBelow: 0,
  burnActual: 0
}

/**
 * Comparación de flotantes con tolerancia.
 *
 * Hace falta cuando lo que se compara es una RESTA o un ida y vuelta de
 * redondeo, no un valor que el motor devuelve. `1.1 - 1` da
 * `0.10000000000000009` en binario, y el importe de 6 decimales que guarda el
 * panel no puede volver a multiplicarse por 60 y dar exactamente el original.
 * Los valores que el motor sí redondea se comparan con `assert.equal` a secas.
 */
function cerca (a, b, msg, tolerancia = 1e-6) {
  assert.ok(Math.abs(a - b) < tolerancia, `${msg || 'diferencia'}: ${a} vs ${b}`)
}

/** Cotiza un payload de punta a punta con los precios de prueba. */
async function cotizar (payload, extra = {}) {
  const ctx = { ...CTX_BASE, ...extra }
  const resueltos = await quoting.resolverItems(payload.items, ctx)
  return quoting.cotizar(payload, { ...ctx, resueltos })
}

const vmDePlan = (ref, overrides = {}) => ({
  ref, kind: 'vm', label: ref, quantity: 1, config: { plan_id: 1, public_ip: true, ...overrides }
})
const red = (ref) => ({ ref, kind: 'vpn_network', label: ref, quantity: 1, config: {} })

// ---------------------------------------------------------------------------
// Aritmética del período
// ---------------------------------------------------------------------------

test('el total es la tarifa horaria por las horas del período', async () => {
  const r = await cotizar({ period_unit: 'month', period_count: 5, items: [vmDePlan('i1')], links: [] })

  // Plan 1/h + IP pública 0.1/h = 1.1/h
  assert.equal(r.totals.hourly, 1.1)
  assert.equal(r.period.hours, 5 * HORAS_MES)
  assert.equal(r.totals.period_total, quoting.r6(1.1 * 5 * HORAS_MES))
})

test('un año son doce meses exactos, no 8760 escrito a mano', async () => {
  const mes = await cotizar({ period_unit: 'month', period_count: 12, items: [vmDePlan('i1')], links: [] })
  const año = await cotizar({ period_unit: 'year', period_count: 1, items: [vmDePlan('i1')], links: [] })
  assert.equal(año.totals.period_total, mes.totals.period_total)
  assert.equal(año.period.hours, HORAS_MES * 12)
})

test('las unidades chicas prorratean hacia abajo', async () => {
  const hora = await cotizar({ period_unit: 'hour', period_count: 1, items: [vmDePlan('i1')], links: [] })
  const minuto = await cotizar({ period_unit: 'minute', period_count: 60, items: [vmDePlan('i1')], links: [] })
  assert.equal(minuto.totals.period_total, hora.totals.period_total)
})

test('la cantidad multiplica la línea, y el desglose la acompaña', async () => {
  const r = await cotizar({
    period_unit: 'hour', period_count: 1,
    items: [{ ...vmDePlan('i1'), quantity: 3 }], links: []
  })
  assert.equal(r.items[0].unit_hourly, 1.1)
  assert.equal(r.items[0].hourly, 3.3)
  // El desglose tiene que SUMAR el total de la línea, no una fracción de él: si
  // las sublíneas quedaran por unidad, el usuario vería un desglose que no
  // cierra con su propio total.
  const suma = quoting.r6(r.items[0].lines.reduce((a, l) => a + l.hourly, 0))
  assert.equal(suma, r.items[0].hourly)
})

// ---------------------------------------------------------------------------
// La misma tarifa que el motor de cobro
// ---------------------------------------------------------------------------

test('la tarifa de una VM es exactamente la de billing.rateFor', async () => {
  const billing = require('../src/services/billing')
  const r = await cotizar({ period_unit: 'hour', period_count: 1, items: [vmDePlan('i1')], links: [] })
  const esperado = billing.rateFor(
    { plan: PLAN, vcpus: PLAN.vcpus, memoryMb: PLAN.memory_mb, diskGb: PLAN.disk_gb, hasPublicIp: true },
    SETTINGS
  )
  assert.equal(r.items[0].unit_hourly, quoting.r6(esperado))
})

test('la IP pública se suma al plan y va en su propia sublínea', async () => {
  const con = await cotizar({ period_unit: 'hour', period_count: 1, items: [vmDePlan('i1', { public_ip: true })], links: [] })
  const sin = await cotizar({
    period_unit: 'hour', period_count: 1,
    items: [vmDePlan('i1', { public_ip: false }), red('r1')],
    links: [{ source_ref: 'r1', target_ref: 'i1', relation: 'vpn_reaches_vm' }]
  })

  cerca(con.items[0].unit_hourly - sin.items[0].unit_hourly, SETTINGS.price_per_public_ip_hour, 'la diferencia tiene que ser el precio de la IP')
  assert.ok(con.items[0].lines.find((l) => l.key === 'public_ip'), 'falta la sublínea de la IP pública')
  assert.equal(sin.items[0].lines.find((l) => l.key === 'public_ip'), undefined)
})

test('los recursos de una VM con plan salen del PLAN, no del pedido', async () => {
  // Si salieran del pedido se podría cotizar un plan barato con los recursos de
  // uno caro, que es el mismo cuidado que tiene el alta real.
  const r = await cotizar({
    period_unit: 'hour', period_count: 1,
    items: [vmDePlan('i1', { vcpus: 64, memory_mb: 262144, disk_gb: 4096 })], links: []
  })
  assert.equal(r.items[0].unit_hourly, 1.1)
  assert.equal(r.items[0].describe.vars.vcpus, PLAN.vcpus)
})

test('una VM a medida se cotiza con los precios por unidad', async () => {
  const r = await cotizar({
    period_unit: 'hour',
    period_count: 1,
    items: [{ ref: 'i1', kind: 'vm', label: 'a medida', quantity: 1, config: { vcpus: 4, memory_mb: 8192, disk_gb: 100, public_ip: true } }],
    links: []
  })
  // 4*0.01 + 8*0.02 + 100*0.001 + 0.1 = 0.04 + 0.16 + 0.1 + 0.1
  assert.equal(r.items[0].unit_hourly, 0.4)
})

// ---------------------------------------------------------------------------
// La red VPN
// ---------------------------------------------------------------------------

test('la red VPN se cobra UNA vez, alcance a las máquinas que alcance', async () => {
  // Es el error fácil de este módulo: cobrarla una vez por cada VM enlazada.
  const una = await cotizar({
    period_unit: 'hour',
    period_count: 1,
    items: [vmDePlan('vm1', { public_ip: false }), red('r1')],
    links: [{ source_ref: 'r1', target_ref: 'vm1', relation: 'vpn_reaches_vm' }]
  })
  const tres = await cotizar({
    period_unit: 'hour',
    period_count: 1,
    items: [vmDePlan('vm1', { public_ip: false }), vmDePlan('vm2', { public_ip: false }), vmDePlan('vm3', { public_ip: false }), red('r1')],
    links: [
      { source_ref: 'r1', target_ref: 'vm1', relation: 'vpn_reaches_vm' },
      { source_ref: 'r1', target_ref: 'vm2', relation: 'vpn_reaches_vm' },
      { source_ref: 'r1', target_ref: 'vm3', relation: 'vpn_reaches_vm' }
    ]
  })

  const redDe = (r) => r.items.find((i) => i.kind === 'vpn_network').hourly
  assert.equal(redDe(una), SETTINGS.price_per_vpn_network_hour)
  assert.equal(redDe(tres), SETTINGS.price_per_vpn_network_hour)
  // El total sube sólo por las dos VMs de más.
  cerca(tres.totals.hourly - una.totals.hourly, 2, 'el total sólo puede subir por las dos VMs de más')
})

// ---------------------------------------------------------------------------
// La regla del caso de uso
// ---------------------------------------------------------------------------

test('una VM privada SIN red VPN enlazada invalida el presupuesto', async () => {
  const r = await cotizar({
    period_unit: 'month', period_count: 1,
    items: [vmDePlan('i1', { public_ip: false })], links: []
  })
  assert.equal(r.valid, false)
  assert.ok(r.problems.some((p) => p.key === 'quotes.problem.privateNeedsVpn'))
  // Y el problema queda colgado del ítem, para poder pintarlo en rojo.
  assert.ok(r.items[0].problems.length > 0)
})

test('con la red enlazada, el mismo presupuesto es válido', async () => {
  const r = await cotizar({
    period_unit: 'month', period_count: 1,
    items: [vmDePlan('i1', { public_ip: false }), red('r1')],
    links: [{ source_ref: 'r1', target_ref: 'i1', relation: 'vpn_reaches_vm' }]
  })
  assert.equal(r.valid, true)
  assert.equal(r.problems.length, 0)
})

test('una VM con IP pública no necesita red VPN', async () => {
  const r = await cotizar({ period_unit: 'month', period_count: 1, items: [vmDePlan('i1', { public_ip: true })], links: [] })
  assert.equal(r.valid, true)
})

test('una red que no alcanza a nadie es un AVISO, no un problema', async () => {
  // Es plata por algo que no sirve, pero cotizarlo no rompe nada: bloquear el
  // presupuesto por eso sería tratar al usuario como si no supiera qué arma.
  const r = await cotizar({ period_unit: 'month', period_count: 1, items: [red('r1')], links: [] })
  assert.equal(r.valid, true)
  assert.ok(r.warnings.some((w) => w.key === 'quotes.warning.vpnReachesNothing'))
})

// ---------------------------------------------------------------------------
// Créditos a cargar
// ---------------------------------------------------------------------------

test('los créditos a cargar descuentan el saldo usable, no el saldo a secas', async () => {
  const items = [vmDePlan('i1')] // 1.1/h
  const total = quoting.r6(1.1 * HORAS_MES)

  // Sin saldo: hay que cargar todo.
  const cero = await cotizar({ period_unit: 'month', period_count: 1, items, links: [] })
  assert.equal(cero.credits.required, total)

  // Con saldo de sobra: nada.
  const sobra = await cotizar({ period_unit: 'month', period_count: 1, items, links: [] }, { balance: total + 100 })
  assert.equal(sobra.credits.required, 0)

  // Y acá está el punto: `suspend_below` NO es plata disponible. Con saldo justo
  // pero un umbral de 50, faltan esos 50.
  const conUmbral = await cotizar(
    { period_unit: 'month', period_count: 1, items, links: [] },
    { balance: total, suspendBelow: 50 }
  )
  assert.equal(conUmbral.credits.required, 50)
})

test('un umbral negativo (deuda permitida) pide menos, no más', async () => {
  const items = [vmDePlan('i1')]
  const total = quoting.r6(1.1 * HORAS_MES)
  const r = await cotizar({ period_unit: 'month', period_count: 1, items, links: [] }, { balance: 0, suspendBelow: -100 })
  assert.equal(r.credits.required, quoting.r6(total - 100))
})

test('el consumo que ya está andando va en una cifra APARTE', async () => {
  // No puede entrar en el total del presupuesto -- sería cobrarle dos veces lo
  // mismo-- pero sin él la cifra de "cargá esto" miente por lo bajo.
  const items = [vmDePlan('i1')]
  const r = await cotizar({ period_unit: 'month', period_count: 1, items, links: [] }, { burnActual: 2 })

  assert.equal(r.totals.hourly, 1.1, 'el consumo actual no puede inflar el total del presupuesto')
  assert.equal(r.credits.required_with_current_burn - r.credits.required, quoting.r6(2 * HORAS_MES))
})

// ---------------------------------------------------------------------------
// Equivalencias y permisos
// ---------------------------------------------------------------------------

test('las equivalencias son la misma canasta en cada cadencia', async () => {
  const r = await cotizar({ period_unit: 'day', period_count: 3, items: [vmDePlan('i1')], links: [] })
  const e = r.totals.equivalencias
  assert.equal(e.hour, r.totals.hourly)
  assert.equal(e.day, quoting.r6(r.totals.hourly * 24))
  assert.equal(e.month, quoting.r6(r.totals.hourly * HORAS_MES))
  assert.equal(e.year, quoting.r6(e.month * 12))
  // El de por minuto no puede volver exacto: redondear a 6 decimales una cifra
  // por minuto pierde hasta 5e-7 en cada uno, y por 60 eso son ~3e-5. Es del
  // formato de importe, no del cálculo -- el total del período NO se arma
  // multiplicando el precio por minuto, sino la tarifa horaria por las horas.
  cerca(e.minute * 60, e.hour, 'el precio por minuto por 60 tiene que dar el de la hora', 1e-4)
})

test('cotizar a medida exige `plans.manage`; con un plan del catálogo no exige nada', async () => {
  const ctx = { ...CTX_BASE }
  const aMedida = await quoting.resolverItems(
    [{ ref: 'i1', kind: 'vm', quantity: 1, config: { vcpus: 2, memory_mb: 2048, disk_gb: 20, public_ip: false } }], ctx
  )
  assert.deepEqual(quoting.permisosQueExige(aMedida), ['plans.manage'])

  const delCatalogo = await quoting.resolverItems([vmDePlan('i1')], ctx)
  assert.deepEqual(quoting.permisosQueExige(delCatalogo), [])
})

test('un `kind` que nadie registró no rompe: queda como problema del ítem', async () => {
  const r = await cotizar({
    period_unit: 'month', period_count: 1,
    items: [{ ref: 'i1', kind: 'teletransportador', quantity: 1, config: {} }], links: []
  })
  assert.equal(r.valid, false)
  assert.ok(r.problems.some((p) => p.key === 'errors.quotes.unknownKind'))
  assert.equal(r.totals.hourly, 0)
})

test('un plan que ya no existe se reporta, no explota', async () => {
  const r = await cotizar({
    period_unit: 'month', period_count: 1,
    items: [{ ref: 'i1', kind: 'vm', quantity: 1, config: { plan_id: 999, public_ip: true } }], links: []
  })
  assert.equal(r.valid, false)
  assert.ok(r.problems.some((p) => p.key === 'errors.quotes.planNotFound'))
})

test('un enlace a un ítem inexistente se ignora en vez de romper el cálculo', async () => {
  // La ruta ya lo rechaza en la validación; el motor tiene que sobrevivir igual,
  // porque también lo llama el rearmado de un presupuesto guardado.
  const r = await cotizar({
    period_unit: 'month', period_count: 1,
    items: [vmDePlan('i1')],
    links: [{ source_ref: 'fantasma', target_ref: 'i1', relation: 'vpn_reaches_vm' }]
  })
  assert.equal(r.items[0].links.in.length, 0)
})

// ---------------------------------------------------------------------------
// El registro
// ---------------------------------------------------------------------------

test('el catálogo marca "a medida" según el permiso, sin esconder el concepto', async () => {
  const comun = cotizables.catalogo(() => false)
  const vm = comun.find((k) => k.kind === 'vm')
  assert.equal(vm.allowed, true, 'un usuario común igual tiene que poder cotizar una VM de plan')
  assert.equal(vm.custom_allowed, false)

  const admin = cotizables.catalogo(() => true)
  assert.equal(admin.find((k) => k.kind === 'vm').custom_allowed, true)
})

test('todo cotizable declara la interfaz completa', () => {
  // Es lo que hace que agregar un concepto sea una entrada y no una cacería de
  // llamadas rotas repartidas por el motor, el informe y el PDF.
  for (const [kind, c] of Object.entries(cotizables.COTIZABLES)) {
    for (const metodo of ['configSchema', 'permisos', 'resolver', 'tarifa', 'describe', 'relaciones']) {
      assert.ok(c[metodo], `el cotizable "${kind}" no declara ${metodo}`)
    }
    assert.equal(c.kind, kind, `la clave y el \`kind\` de "${kind}" no coinciden`)
  }
})
