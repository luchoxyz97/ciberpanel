'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const billing = require('../src/services/billing')
const {
  HORAS_MES, HORAS_POR_UNIDAD, UNIDADES_DE_PERIODO, DECIMALES_TARIFA
} = require('../src/utils/schemas')

/**
 * La unidad de venta (`billing_settings.price_unit`) decide COMO SE ESCRIBE un
 * precio, no cuanto se cobra.
 *
 * Son dos afirmaciones distintas y las dos hay que sostenerlas:
 *
 *   1. Cambiar la unidad no mueve ni un centavo de lo que se cobra.
 *   2. Escribir un precio en una unidad y volver a mirarlo devuelve el mismo
 *      precio, en pantalla y con los seis decimales en los que el panel muestra
 *      la plata.
 *
 * La segunda es la que obligo a ensanchar las columnas a `decimal(18,10)`, y los
 * dos ultimos tests son los que muestran donde exactamente fallaba antes.
 * Ver `migrations/20260813000007_tarifas_mas_finas.js`.
 */

/** Los decimales con los que el panel escribe un importe. */
const DECIMALES_CREDITO = 6

/** Plan Basico del catalogo de fabrica: 5 creditos al mes sobre 730 h. */
const BASICO_POR_HORA = Number((5 / HORAS_MES).toFixed(DECIMALES_TARIFA))

const SETTINGS_BASE = {
  price_per_vcpu_hour: 0.0034246575,
  price_per_gb_ram_hour: 0.0013698630,
  price_per_gb_disk_hour: 0.0000684932,
  price_per_public_ip_hour: 0.0109589041,
  price_per_vpn_network_hour: 0.0041095890
}

/** Como quedaria guardada una tarifa que se escribio en `unidad`. */
function guardar (monto, unidad) {
  return Number((monto / HORAS_POR_UNIDAD[unidad]).toFixed(DECIMALES_TARIFA))
}

/** Y como vuelve a la pantalla. */
function mostrar (hourly, unidad) {
  return hourly * HORAS_POR_UNIDAD[unidad]
}

// ---------------------------------------------------------------------------
// 1. La unidad no cambia lo que se cobra
// ---------------------------------------------------------------------------

test('la tarifa de una VM es la misma con cualquier unidad de venta', () => {
  const plan = { price_per_hour: BASICO_POR_HORA, price_per_public_ip_hour: null }

  const tarifas = UNIDADES_DE_PERIODO.map((price_unit) =>
    billing.rateFor(
      { plan, hasPublicIp: true },
      { ...SETTINGS_BASE, price_unit }
    ))

  // Todas iguales entre si Y iguales a la cuenta a mano: no alcanza con que no
  // varien, tienen que valer lo que corresponde.
  const esperada = BASICO_POR_HORA + SETTINGS_BASE.price_per_public_ip_hour
  for (const tarifa of tarifas) assert.equal(tarifa, esperada)
})

test('la tarifa de una VM a medida tampoco depende de la unidad', () => {
  const recursos = { vcpus: 2, memoryMb: 4096, diskGb: 40, hasPublicIp: false }

  const conMinutos = billing.rateFor(recursos, { ...SETTINGS_BASE, price_unit: 'minute' })
  const conMeses = billing.rateFor(recursos, { ...SETTINGS_BASE, price_unit: 'month' })

  assert.equal(conMinutos, conMeses)
  assert.ok(conMinutos > 0, 'la tarifa no puede ser cero, o el test no probaria nada')
})

// ---------------------------------------------------------------------------
// 2. La tabla de conversion
// ---------------------------------------------------------------------------

test('las unidades guardan entre si la relacion que dice su nombre', () => {
  assert.equal(HORAS_POR_UNIDAD.hour, 1)
  assert.equal(HORAS_POR_UNIDAD.minute * 60, 1)
  assert.equal(HORAS_POR_UNIDAD.day, 24)
  assert.equal(HORAS_POR_UNIDAD.year, HORAS_POR_UNIDAD.month * 12)
  // El mes promedio y no 30 dias: 730 = 365*24/12. Con 720 el precio que se
  // escribe y el que se cobra dejarian de coincidir.
  assert.equal(HORAS_POR_UNIDAD.month, 730)
})

test('la lista de unidades y la tabla cubren exactamente lo mismo', () => {
  // Si se separan, una unidad valida en un presupuesto seria invalida en el
  // ajuste de precios -o al reves-, y el sintoma seria un `undefined` que
  // convierte cualquier tarifa en `NaN`.
  assert.deepEqual([...UNIDADES_DE_PERIODO].sort(), Object.keys(HORAS_POR_UNIDAD).sort())
})

// ---------------------------------------------------------------------------
// 3. La ida y vuelta, que es lo que obligo a ensanchar las columnas
// ---------------------------------------------------------------------------

test('un precio escrito en cualquier unidad se lee igual en pantalla', () => {
  // Precios redondos, que son los que alguien escribe de verdad.
  const escritos = [5, 10, 0.5, 0.05, 1234.5]

  for (const unidad of UNIDADES_DE_PERIODO) {
    for (const escrito of escritos) {
      const enPantalla = mostrar(guardar(escrito, unidad), unidad).toFixed(DECIMALES_CREDITO)
      assert.equal(
        enPantalla, escrito.toFixed(DECIMALES_CREDITO),
        `${escrito} por ${unidad} se lee ${enPantalla}`
      )
    }
  }
})

test('una tarifa ya guardada sobrevive a un guardado que no la toca', () => {
  // El caso real: el plan existe con su tarifa horaria, alguien abre el dialogo
  // y aprieta Guardar sin cambiar nada. El formulario reescribe la tarifa a
  // partir del monto que mostro.
  for (const unidad of UNIDADES_DE_PERIODO) {
    let tarifa = BASICO_POR_HORA
    for (let i = 0; i < 10; i++) tarifa = guardar(mostrar(tarifa, unidad), unidad)
    assert.equal(tarifa, BASICO_POR_HORA, `se erosiono guardando en ${unidad}`)
  }
})

test('con seis decimales, un plan de 5 al mes dice 4,999770', () => {
  // La regresion que justifica `decimal(18,10)`, escrita como test para que se
  // vea el numero: si algun dia alguien angosta las columnas, esto falla.
  //
  // No se erosiona con cada guardado -es estable-, pero es lo que el cliente LEE
  // en el catalogo, en el asistente de alta y en el detalle de su maquina, y no
  // es el precio que el operador escribio.
  const guardarCon6 = (monto, unidad) => Number((monto / HORAS_POR_UNIDAD[unidad]).toFixed(6))

  assert.equal(mostrar(guardarCon6(5, 'month'), 'month').toFixed(6), '4.999770')
  assert.equal(mostrar(guardarCon6(1, 'day'), 'day').toFixed(6), '1.000008')

  // Con la escala de hoy, los dos vuelven exactos.
  assert.equal(mostrar(guardar(5, 'month'), 'month').toFixed(6), '5.000000')
  assert.equal(mostrar(guardar(1, 'day'), 'day').toFixed(6), '1.000000')
})

test('el minuto y la hora nunca perdieron nada, ni siquiera con seis decimales', () => {
  // Vale anotarlo porque es lo que acota el problema: convertir a una unidad mas
  // chica MULTIPLICA, y multiplicar no agrega decimales. El que pierde es el
  // camino hacia las unidades grandes -mes, dia, año-, que divide.
  const guardarCon6 = (monto, unidad) => Number((monto / HORAS_POR_UNIDAD[unidad]).toFixed(6))
  for (const escrito of [0.05, 0.000114, 1.5]) {
    for (const unidad of ['minute', 'hour']) {
      assert.equal(mostrar(guardarCon6(escrito, unidad), unidad).toFixed(6), escrito.toFixed(6))
    }
  }
})
