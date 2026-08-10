'use strict'

/**
 * Cuentas trial: quien todavia no pago no toma una IP publica dedicada.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACE FALTA UN ESTADO Y NO ALCANZA CON EL SALDO
 * ------------------------------------------------------------------------
 *
 * Pedir `public_ip: true` nunca requirio permiso, y esta bien que asi sea: lo
 * dice `routes/vms.js`, "no es una atribucion, es una compra". Lo que la limitaba
 * eran dos cosas -- tener saldo y que quedara alguna IP libre en el pool-- y las
 * dos son insuficientes contra una cuenta que no paga.
 *
 * El motivo es que **suspender una VM no libera su IP**. `suspendForDebt` marca
 * `admin_suspended` y nada mas; la direccion vuelve al pool solo al borrar la VM,
 * al sacarle la publica en un resize o al reasignarla, y no hay ningun barrido
 * que limpie lo abandonado. Una cuenta que se queda sin saldo deja de consumir
 * creditos pero **sigue reteniendo la IP para siempre**.
 *
 * O sea que el saldo no acota el consumo del recurso escaso: solo acota cuanto
 * tiempo la VM sirve para algo. Con 17 direcciones en total, un puñado de altas
 * que nadie va a pagar vacia el pool de forma permanente.
 *
 * ------------------------------------------------------------------------
 * TODA CUENTA NACE TRIAL
 * ------------------------------------------------------------------------
 *
 * El DEFAULT es `true` y no `false`, y no es un detalle de comodidad: es lo que
 * hace que la regla no dependa de acordarse de encender el flag en cada camino
 * de alta. Si el default fuera `false`, cada forma nueva de crear una cuenta
 * -- otra pasarela, una invitacion, un import-- empezaria fuera del trial por
 * omision, que es exactamente al reves de lo que conviene: el error por defecto
 * tiene que ser el conservador.
 *
 * Se sale del trial pagando (un `payments` que llega a `approved`) o porque un
 * administrador lo decide desde el panel. Notar que **no hay ningun enganche con
 * los codigos promocionales**: el trial no es "canjeaste un cupon" sino "todavia
 * no pagaste", que ademas cubre a quien se registra sin cupon ninguno.
 *
 * ------------------------------------------------------------------------
 * EL BACKFILL NO ES OPCIONAL
 * ------------------------------------------------------------------------
 *
 * Con el DEFAULT solo, al desplegar esto TODAS las cuentas que ya existen
 * pasarian a trial de golpe y perderian la posibilidad de pedir una IP nueva
 * -- incluidos los clientes que ya pagaron y el propio superadmin--. El UPDATE de
 * abajo es lo que sostiene la misma promesa que hace el `DEFAULT 1` de
 * `20260810000002_promo_usos_por_usuario`: ninguna cuenta que ya existe cambia de
 * significado al desplegar esto.
 *
 * Van en ese orden --primero la columna con su default, despues el UPDATE-- y no
 * al reves: el default gobierna las filas FUTURAS y el UPDATE las PASADAS. Son
 * dos poblaciones distintas y por eso no se pisan.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('users', (t) => {
    t.boolean('is_trial').notNullable().defaultTo(true)
  })

  // Las cuentas que ya existian son clientes, no pruebas. Ver arriba.
  await knex('users').update({ is_trial: false })
}

exports.down = async function down (knex) {
  // Limpio: la columna no tiene FK ni indice propio, asi que no aplica el baile
  // de orden que documentan las dos migraciones de codigos promocionales.
  await knex.schema.alterTable('users', (t) => {
    t.dropColumn('is_trial')
  })
}
