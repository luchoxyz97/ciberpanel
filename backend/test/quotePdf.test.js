'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { montoAuto } = require('../src/services/quotePdf')
const quoting = require('../src/services/quoting')
const { HORAS_POR_UNIDAD } = require('../src/utils/schemas')

/**
 * El formato de los importes del PDF.
 *
 * Existe por un bug reportado desde el otro lado: un presupuesto de UN MINUTO
 * salia impreso con la columna de totales entera en "0,00" -- el item, el
 * desglose, el total y los creditos a cargar--. O sea un documento que le decia
 * a un cliente que todo era gratis.
 *
 * La causa no fue el calculo, que devolvia `0,000411` perfectamente: fue que el
 * PDF formateaba con dos decimales fijos. Y la causa de FONDO es que el panel
 * cobra por hora y prorratea por segundo, asi que los importes normales de este
 * modulo van de `0,000114` a `732,00`: seis ordenes de magnitud que ningun
 * numero fijo de decimales cubre.
 */

test('ningun importe distinto de cero se imprime como cero', () => {
  // La regla, dicha de la forma mas directa posible.
  const importes = [0.000114, 0.000411, 0.004110, 0.013699, 0.024658, 0.5, 0.999999]
  for (const n of importes) {
    const s = montoAuto(n, 'es')
    assert.notEqual(s, '0,00', `${n} se imprimio como "0,00"`)
    assert.ok(/[1-9]/.test(s), `${n} se imprimio sin un solo digito significativo: "${s}"`)
  }
})

test('el cero tambien lleva la escala completa', () => {
  // Antes se imprimia "0,00": la regla era adaptativa y el cero caia del lado de
  // los dos decimales. Con una cifra fija no hay lado, y el cero no es un caso
  // especial -- el PDF ya cambia el rotulo cuando no hay nada que cargar, que es
  // donde de verdad se comunica ese caso.
  assert.equal(montoAuto(0, 'es'), '0,000000')
})

test('de 1 para arriba tambien van seis, y eso es lo que se paga', () => {
  // La contracara de tener UNA sola regla, y esta escrita para que se vea: antes
  // esto daba "305,00". Se acepta a cambio de que el mismo importe no pueda
  // escribirse de dos formas segun la pantalla que lo muestre.
  assert.equal(montoAuto(305.0013, 'es'), '305,001300')
  assert.equal(montoAuto(18, 'es'), '18,000000')
  assert.equal(montoAuto(1, 'es'), '1,000000')
})

test('el separador decimal sigue al idioma', () => {
  assert.equal(montoAuto(0.000411, 'es'), '0,000411')
  assert.equal(montoAuto(0.000411, 'en'), '0.000411')
  // Lo que se prueba acá son los DOS separadores a la vez -- el de miles y el
  // decimal, que en español van al revés que en inglés--, no la precisión. Los
  // ceros de la derecha son del cambio a seis fijos.
  assert.equal(montoAuto(1234.5, 'es'), '1.234,500000')
  assert.equal(montoAuto(1234.5, 'en'), '1,234.500000')
})

test('un periodo sub-hora no colapsa a cero, y sus lineas suman el total', () => {
  // El presupuesto del reporte, reconstruido: un plan de 10/mes con IP publica
  // de 8/mes, por un minuto. Es el caso mas chico que el panel sabe cotizar.
  const settings = {
    currency: 'créditos',
    suspend_below: 0,
    price_per_vcpu_hour: 0,
    price_per_gb_ram_hour: 0,
    price_per_gb_disk_hour: 0,
    price_per_public_ip_hour: 8 / 730,
    price_per_vpn_network_hour: 3 / 730
  }
  const plan = {
    id: 1, name: 'Estándar', vcpus: 2, memory_mb: 4096, disk_gb: 40,
    price_per_hour: 10 / 730, price_per_public_ip_hour: null, enabled: true
  }
  const payload = {
    period_unit: 'minute',
    period_count: 1,
    items: [{ ref: 'i1', kind: 'vm', label: 'web-01', quantity: 1, config: { plan_id: 1, public_ip: true } }],
    links: []
  }

  return quoting.resolverItems(payload.items, { planesPorId: new Map([[1, plan]]) }).then((resueltos) => {
    const r = quoting.cotizar(payload, { settings, resueltos, balance: 0, suspendBelow: 0 })

    assert.equal(r.period.hours, HORAS_POR_UNIDAD.minute)
    assert.ok(r.totals.period_total > 0, 'un minuto de una VM no puede costar cero')
    assert.notEqual(montoAuto(r.totals.period_total, 'es'), '0,00')

    // Y lo que el usuario ve en el papel tiene que cerrar: el desglose suma la
    // linea, y la linea suma el total. Con la columna `period_hours` a cuatro
    // decimales, el item daba 0,000412 y el total 0,000411.
    const item = r.items[0]
    const sumaSublineas = quoting.r6(item.lines.reduce((a, l) => a + l.period_total, 0))
    assert.equal(sumaSublineas, item.period_total, 'el desglose no suma el total de la línea')
    assert.equal(item.period_total, r.totals.period_total, 'la línea no suma el total del presupuesto')
  })
})
