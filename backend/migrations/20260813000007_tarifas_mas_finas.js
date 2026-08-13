'use strict'

/**
 * Las tarifas horarias pasan de `decimal(12,6)` a `decimal(18,10)`.
 *
 * ------------------------------------------------------------------------
 * EL PROBLEMA CONCRETO: EL PRECIO QUE SE MUESTRA NO ES EL QUE SE ESCRIBIO
 * ------------------------------------------------------------------------
 *
 * La tarifa se guarda por hora, pero se escribe en la unidad de venta
 * (`20260813000006_unidad_de_precio.js`), y pasar de una unidad GRANDE a la hora
 * DIVIDE. Ahi es donde se pierden digitos:
 *
 *   escribo   5 por mes -> 5/730 = 0,006849  -> x730 -> se lee 4,999770
 *   escribo   1 por dia -> 1/24  = 0,041667  -> x24  -> se lee 1,000008
 *
 * Con `decimal(12,6)` eso no es un decimal de mas escondido: es lo que el
 * cliente LEE en el catalogo, en el asistente de alta y en el detalle de su
 * maquina. El operador escribio 5 y el panel dice 4,999770.
 *
 * No se erosiona con cada guardado -es estable, y `montoEnUnidad` del frontend
 * se encarga de que reescribir el plan no lo mueva-, pero estable y equivocado
 * sigue siendo equivocado, y hoy pasa en el mes, que es la unidad de fabrica.
 *
 * Las unidades CHICAS nunca tuvieron el problema: pasar a minutos multiplica, y
 * multiplicar no agrega decimales. Todo esto esta escrito como test en
 * `test/unidadDePrecio.test.js`, con los numeros a la vista.
 *
 * Ya paso dos veces en este repo y las dos veces la cura fue la misma:
 * `20260807000012_saldo_seis_decimales.js` (el saldo, al bajar el ciclo de cobro
 * a un minuto) y `20260809000006_presupuesto_horas_precisas.js` (las horas de un
 * presupuesto, al cotizar por minuto). Diez decimales dejan el error de `5/730`
 * en 2e-11 por hora, invisible contra los seis en los que se muestra la plata;
 * ocho digitos enteros son de sobra para cualquier tarifa concebible.
 *
 * ------------------------------------------------------------------------
 * QUE ENTRA Y QUE NO
 * ------------------------------------------------------------------------
 *
 * Entran las columnas de TARIFA: las que se multiplican por tiempo. Ahi es donde
 * la escala del numero depende de la unidad en que se lo mire.
 *
 * NO entran `users.credits`, `credit_transactions.amount`/`balance_after`,
 * `billing_settings.credit_price` ni `payments.credit_price`. Esas son PLATA, no
 * tarifas: no se multiplican por tiempo, y `billing.record` redondea a seis
 * decimales de todas formas. Seis decimales es la escala del dinero de este
 * panel; ensancharla solo agregaria ceros a la pantalla.
 *
 * `vms.hourly_rate` y `vpn_networks.hourly_rate` SI entran aunque sean copias
 * congeladas al crear el recurso, y justamente por eso: si el plan gana
 * decimales y la copia no, la tarifa congelada deja de coincidir con el plan del
 * que salio, y el panel mostraria dos numeros distintos para lo mismo.
 *
 * ------------------------------------------------------------------------
 * ES UN CAMBIO SIN RIESGO PARA LOS DATOS
 * ------------------------------------------------------------------------
 *
 * Ensanchar un decimal es lossless: `0,006849` sigue valiendo `0,006849`, ahora
 * escrito `0,0068490000`. No hay backfill que hacer -- a diferencia de
 * `20260809000006`, donde el valor guardado estaba mal y habia que recalcularlo,
 * aca los valores estan bien y solo les sobra lugar.
 *
 * El catalogo de fabrica ya venia con el problema puesto: el plan "Basico" se
 * siembra como 5 por mes y se leia 4,999770. El seed tambien pasa a redondear
 * con `DECIMALES_TARIFA`, asi que una instalacion NUEVA arranca sin esto.
 *
 * A una instalacion que ya existe NO se le recalculan los precios, y no es un
 * olvido. `0,006849` es la tarifa que se le esta cobrando de verdad a las VMs
 * vivas; "el operador queria decir 5" es una suposicion, y una migracion que
 * supone precios cambia lo que alguien cobra sin que nadie se lo haya pedido.
 * Los planes viejos siguen leyendose 4,999770 hasta que alguien reescriba el
 * precio desde el panel -- ahi si queda guardado como 5 exacto.
 */

/** Cada columna con su forma exacta: `.alter()` reescribe la definicion entera. */
const COLUMNAS = [
  ['plans', 'price_per_hour', { notNullable: true }],
  ['plans', 'price_per_public_ip_hour', { nullable: true }],
  ['billing_settings', 'price_per_vcpu_hour', { notNullable: true, default: 0 }],
  ['billing_settings', 'price_per_gb_ram_hour', { notNullable: true, default: 0 }],
  ['billing_settings', 'price_per_gb_disk_hour', { notNullable: true, default: 0 }],
  ['billing_settings', 'price_per_public_ip_hour', { notNullable: true, default: 0 }],
  ['billing_settings', 'price_per_vpn_network_hour', { notNullable: true, default: 0 }],
  ['vms', 'hourly_rate', { notNullable: true, default: 0 }],
  ['vpn_networks', 'hourly_rate', { notNullable: true, default: 0 }],
  ['quotes', 'hourly_total', { notNullable: true }],
  ['quote_items', 'hourly_rate', { notNullable: true }],
  ['quote_items', 'unit_hourly_rate', { notNullable: true }]
]

async function redefinir (knex, precision, escala) {
  for (const [tabla, columna, forma] of COLUMNAS) {
    await knex.schema.alterTable(tabla, (t) => {
      const c = t.decimal(columna, precision, escala)
      if (forma.nullable) c.nullable()
      else c.notNullable()
      // El default se vuelve a declarar SIEMPRE que existia: `alter()` no
      // conserva lo que no se le repite, y una columna que pierde su
      // `DEFAULT 0` rompe cualquier INSERT que hoy la omite.
      if (forma.default !== undefined) c.defaultTo(forma.default)
      c.alter()
    })
  }
}

exports.up = async function up (knex) {
  await redefinir(knex, 18, 10)
}

exports.down = async function down (knex) {
  // Volver a seis decimales trunca las tarifas que hayan usado los cuatro
  // nuevos. Se acepta porque `down` tiene que devolver el esquema anterior, no
  // protegerlo -- el mismo criterio que `20260809000006`.
  await redefinir(knex, 12, 6)
}
