'use strict'

/**
 * El modo de recarga: si el panel cobra por pasarela, a mano, o las dos cosas.
 *
 * ------------------------------------------------------------------------
 * ESTO NO ES "VACIAR MP_ACCESS_TOKEN", Y LA DIFERENCIA CUESTA PLATA
 * ------------------------------------------------------------------------
 *
 * Hasta ahora la unica forma de apagar la compra era borrar el token del `.env`.
 * Parece equivalente y no lo es: `barrerPendientes()` arranca con
 * `if (!mercadoPago.isConfigured()) return`, y `GET /payments/:id` deja de
 * reconsultar por lo mismo. O sea que vaciar el token APAGA TAMBIEN LA
 * CONCILIACION.
 *
 * La consecuencia concreta: alguien que pago un minuto antes del apagado se
 * queda sin sus creditos para siempre. El aviso de Mercado Pago llega a un panel
 * que ya no lo mira, la fila queda `pending`, el barrido no la levanta nunca, y
 * nadie -- ni el usuario ni el operador -- se entera de que falta algo.
 *
 * Con `topup_mode` el token SE QUEDA PUESTO. El panel deja de OFRECER checkouts
 * nuevos, pero sigue escuchando el webhook, sigue reconsultando y sigue
 * acreditando lo que ya se cobro. La bandera gobierna si ofrecemos cobrar, nunca
 * si honramos un cobro.
 *
 * ------------------------------------------------------------------------
 * POR QUE EN `billing_settings` Y NO EN `app_settings`
 * ------------------------------------------------------------------------
 *
 * Porque `credit_price` ya es un interruptor de disponibilidad y vive aca: con
 * el precio en cero la compra no se ofrece. La bandera nueva es ese mismo
 * interruptor dicho bien, y las dos se leen en la MISMA consulta -- una sola
 * foto consistente. Partidas en dos tablas, la respuesta de disponibilidad se
 * armaria con dos lecturas tomadas en momentos distintos y con politicas de
 * cache distintas (`billing.getSettings` cachea 60 s, `app_settings` no cachea),
 * y podria contestar "se puede comprar" con un precio que ya es 0.
 *
 * Ademas comparten permiso (`billing.manage`), endpoint (`PUT
 * /billing/settings`), pantalla (Planes -> Compra de creditos) e invalidacion de
 * cache. Mandar la bandera a otra tabla daria dos formas de apagar lo mismo en
 * dos pantallas con dos permisos.
 *
 * OJO CON UN ARGUMENTO VIEJO: los docblocks de
 * `20260810000004_tope_de_vms_trial.js` y de `services/billing.js` dicen que
 * `quotes.pricing_snapshot` congela la fila ENTERA de `billing_settings`. Ya no
 * es cierto -- `routes/quotes.js` arma `snapshot.settings` campo por campo, con
 * ocho campos enumerados a mano, y ni `credit_price` ni los topes de recarga
 * estan ahi. Agregar esta columna no la mete en ningun presupuesto. (Los dos
 * comentarios se corrigen en este mismo cambio.)
 *
 * NOTA (2026-08-12): esta migracion nacio con TRES valores y `both` significaba
 * "ofrecer las dos vias a la vez". Estaba mal y se corrigio en
 * `20260812000004_la_recarga_manual_es_un_respaldo.js`: el camino manual se
 * DERIVA de que la pasarela no este disponible. Lo de abajo se conserva porque
 * explica por que es un enum y no un booleano, que sigue valiendo.
 *
 * ------------------------------------------------------------------------
 * ENUM Y NO UN BOOLEANO
 * ------------------------------------------------------------------------
 *
 * Un booleano no alcanza por el mismo motivo por el que `GET /network/options`
 * no usa uno: el panel tiene que saber si, ademas de negar la pasarela, OFRECE
 * algo en su lugar. Y con dos booleanos sueltos (`gateway_enabled` +
 * `manual_enabled`) existe el estado "los dos apagados", o sea un panel donde
 * nadie puede cargar saldo por ningun medio. Con el enum ese estado ES
 * IRREPRESENTABLE, que es mas barato que validarlo en cada escritura.
 *
 * DEFAULT `both`: preserva el comportamiento de hoy para la pasarela y de paso
 * arregla el callejon actual -- hoy, con la compra no disponible, el usuario ve
 * un cartel que dice "escribinos" y ninguna forma de hacerlo.
 *
 * `manual_topup_instructions` es la unica parte del camino manual que el codigo
 * no puede adivinar: como querés que te paguen. En NULL se muestra un texto
 * generico de i18n; con valor, lo que escriba el operador.
 *
 * ------------------------------------------------------------------------
 * SIEMBRA
 * ------------------------------------------------------------------------
 *
 * `TOPUP_MODE` del entorno solo se lee ACA, para el valor inicial de una
 * instalacion nueva. Despues manda la base y se edita desde el panel, igual que
 * `PANEL_NAME` (ver `20260807000013_app_settings.js`). El frontend es un build
 * estatico de Vite: no puede leer el `.env` del backend.
 */

const MODOS = ['gateway', 'manual', 'both']

exports.up = async function up (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    // `useNative: false` -> lo escribe como ENUM de MySQL con CHECK, igual que
    // `currency_position`, que ya esta en esta misma tabla.
    t.enu('topup_mode', MODOS, { useNative: false }).notNullable().defaultTo('both')
    t.text('manual_topup_instructions').nullable()
  })

  const pedido = String(process.env.TOPUP_MODE || '').trim()
  const modo = MODOS.includes(pedido) ? pedido : 'both'
  await knex('billing_settings').where({ id: 1 }).update({ topup_mode: modo })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('billing_settings', (t) => {
    t.dropColumn('topup_mode')
    t.dropColumn('manual_topup_instructions')
  })
}
