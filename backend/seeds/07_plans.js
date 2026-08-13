'use strict'

/**
 * Catalogo inicial de planes y precios por unidad.
 *
 * Los numeros son un PUNTO DE PARTIDA, no una tarifa pensada: la idea es que el
 * panel arranque con algo coherente para elegir y que el personal los ajuste
 * desde la pantalla de planes. La escala elegida es "1 credito ~ 1 unidad de
 * moneda por mes" para que los montos se lean facil:
 *
 *   precio_por_hora = precio_mensual / 730     (730 = 365*24/12, el mes promedio)
 *
 * El mes es solo la escala en la que estan PENSADOS estos numeros; con que
 * unidad los muestra el panel lo decide `billing_settings.price_unit`, cuyo
 * valor de fabrica es tambien el mes.
 *
 * `DECIMALES_TARIFA` y no `.toFixed(6)`, que era lo que habia: 5/730 redondeado
 * a seis decimales vuelve a leerse 4,999770, o sea que el catalogo de fabrica
 * arrancaba mostrando un precio que nadie escribio. Con diez, vuelve 5. Ver
 * `migrations/20260813000007_tarifas_mas_finas.js`.
 *
 * Idempotente: si un plan con ese nombre ya existe no se toca, asi reejecutar
 * los seeds no pisa precios que alguien ajusto a mano.
 */

const { HORAS_MES, DECIMALES_TARIFA } = require('../src/utils/schemas')

/**
 * `trial_allowed` se siembra explicito aunque la columna tenga DEFAULT `true`, y
 * los dos valores responden preguntas distintas.
 *
 * El DEFAULT de la migracion existe para NO cambiar el significado de los planes
 * que ya estaban cuando se desplego la columna. El seed decide otra cosa: con que
 * catalogo conviene que arranque una instalacion NUEVA, y ahi la respuesta es que
 * una cuenta que todavia no pago llegue hasta el plan mediano.
 *
 * El corte esta entre Estandar y Avanzado por aritmetica del host, no por gusto:
 * un trial en el plan mas grande se lleva 8 vCPU, asi que con seis cuentas de
 * prueba el servidor esta lleno sin que nadie haya pagado. Acotado a los dos
 * chicos, la misma cuenta ocupa 1 o 2 y hacen falta decenas para llegar al mismo
 * lugar. Se cambia de a un plan desde la pantalla de planes.
 */
const PLANES = [
  { name: 'Básico', description: '1 vCPU · 2 GB RAM · 20 GB disco', vcpus: 1, memory_mb: 2048, disk_gb: 20, mensual: 5, sort_order: 10, trial_allowed: true },
  { name: 'Estándar', description: '2 vCPU · 4 GB RAM · 40 GB disco', vcpus: 2, memory_mb: 4096, disk_gb: 40, mensual: 10, sort_order: 20, trial_allowed: true },
  { name: 'Avanzado', description: '4 vCPU · 8 GB RAM · 80 GB disco', vcpus: 4, memory_mb: 8192, disk_gb: 80, mensual: 20, sort_order: 30, trial_allowed: false },
  { name: 'Alto rendimiento', description: '8 vCPU · 16 GB RAM · 160 GB disco', vcpus: 8, memory_mb: 16384, disk_gb: 160, mensual: 40, sort_order: 40, trial_allowed: false }
]

exports.seed = async function seed (knex) {
  for (const plan of PLANES) {
    const existing = await knex('plans').where({ name: plan.name }).first()
    if (existing) continue

    const { mensual, ...rest } = plan
    await knex('plans').insert({
      ...rest,
      price_per_hour: Number((mensual / HORAS_MES).toFixed(DECIMALES_TARIFA)),
      enabled: true
    })
    console.log(`[seed] plan "${plan.name}" creado (${mensual}/mes)`)
  }

  // Precios por unidad para las VMs a medida. Se derivan de los planes para que
  // armar una a mano cueste parecido a un plan equivalente: si salieran mucho
  // mas barato, el catalogo dejaria de tener sentido.
  const settings = await knex('billing_settings').where({ id: 1 }).first()
  if (settings && Number(settings.price_per_vcpu_hour) === 0) {
    await knex('billing_settings').where({ id: 1 }).update({
      price_per_vcpu_hour: Number((2.5 / HORAS_MES).toFixed(DECIMALES_TARIFA)),
      price_per_gb_ram_hour: Number((1.0 / HORAS_MES).toFixed(DECIMALES_TARIFA)),
      price_per_gb_disk_hour: Number((0.05 / HORAS_MES).toFixed(DECIMALES_TARIFA)),
      // La IP publica NO se deriva de los planes: es un recurso escaso e
      // independiente del computo -son 17 IPv4 en total y no se fabrican mas-.
      // 8 por mes la deja por encima del plan mas barato a proposito, para que
      // pedirla sea una decision y no un "por las dudas". Un plan puede pisar
      // este valor con su propia `price_per_public_ip_hour`.
      price_per_public_ip_hour: Number((8.0 / HORAS_MES).toFixed(DECIMALES_TARIFA)),
      updated_at: knex.fn.now()
    })
    console.log('[seed] precios por unidad inicializados')
  }

  // La red VPN va en SU PROPIO `if` y no adentro del de arriba, y no es un
  // detalle de estilo: aquel esta guardado por `price_per_vcpu_hour === 0`, asi
  // que en una base ya sembrada NO CORRE NUNCA. Sumar la columna ahi adentro
  // habria dejado el precio en 0 en produccion -- que es justo donde importa--
  // sin que nada fallara ni avisara.
  //
  // 3 por mes: una red no consume computo ni una IPv4, pero reserva un bloque
  // del rango finito (`10.9.0.0/16` en /28) y escribe peers en el kernel del
  // host. Por debajo del plan mas barato y por encima de cero, que es lo que la
  // vuelve una decision sin volverla prohibitiva. Ajustable desde la pantalla de
  // planes, como todos los demas.
  const vpn = await knex('billing_settings').where({ id: 1 }).first()
  if (vpn && Number(vpn.price_per_vpn_network_hour) === 0) {
    await knex('billing_settings').where({ id: 1 }).update({
      price_per_vpn_network_hour: Number((3.0 / HORAS_MES).toFixed(DECIMALES_TARIFA)),
      updated_at: knex.fn.now()
    })
    console.log('[seed] precio de la red VPN inicializado (3/mes)')
  }
}
