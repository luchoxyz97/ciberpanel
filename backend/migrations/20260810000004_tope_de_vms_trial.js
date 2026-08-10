'use strict'

/**
 * Cuantas VMs puede tener una cuenta de prueba.
 *
 * ------------------------------------------------------------------------
 * EL SALDO NO ACOTA LA CANTIDAD, Y NUNCA LA ACOTO
 * ------------------------------------------------------------------------
 *
 * El modelo de este panel dice que a un usuario lo limita su saldo, y por eso
 * `20260807000007_billing` borro la tabla `user_quotas` con su `max_vms`. Para el
 * GASTO es cierto. Para la CANTIDAD nunca lo fue: `assertCanAfford` exige un solo
 * ciclo de cobro --un minuto-- asi que con la tarifa de una VM de 8 vCPU alcanzan
 * milesimas de credito para crear otra, y otra, y otra.
 *
 * Lo que se rompio con eso: una unica cuenta trial, con los 0,126028 creditos del
 * cupon de bienvenida, creo cinco VMs -- cuatro de 8 vCPU-- y se llevo 36 de los
 * 48 vCPU del tope del host. Nadie mas pudo crear nada.
 *
 * Y no se recupera solo, porque `hostCapacity.comprometido` suma TODAS las VMs sin
 * mirar el estado, con razon: una apagada tiene el disco reservado igual. Cuatro
 * de esas cinco estaban apagadas y seguian ocupando el hierro. Ni apagarse ni la
 * suspension por deuda devuelven nada al pool; solo borrarlas.
 *
 * Esto NO resucita `user_quotas`. No vuelve un tope generico por cuenta: vuelve un
 * tope para quien TODAVIA NO PAGO, que es exactamente la poblacion donde el
 * argumento del saldo no se sostiene, porque su saldo es un regalo nuestro.
 *
 * ------------------------------------------------------------------------
 * POR QUE ACA Y NO EN `capacity_settings`
 * ------------------------------------------------------------------------
 *
 * Parece que un tope que protege al host va con los topes del host, y no: esa
 * tabla tiene un `enabled` que hace que `evaluar()` devuelva "cabe" sin mirar
 * nada. Un tope de trials colgado de ese interruptor quedaria apagado EN SILENCIO
 * el dia que alguien desactive los limites de capacidad -- dos reglas distintas
 * atadas a un switch que solo habla de una.
 *
 * Tampoco en `billing_settings`, aunque ahi viven `suspend_below` y los topes de
 * recarga: `quotes.pricing_snapshot` congela esa fila ENTERA dentro de cada
 * presupuesto. Un presupuesto tiene que congelar precios, no politicas de cuentas;
 * meter esto ahi lo haria viajar en cada cotizacion sin significar nada.
 *
 * Queda en `app_settings`, que es donde ya vive la politica de cuentas
 * (`registration_enabled`, `allowed_email_domains`) y cuya ruta esta detras de
 * `settings.manage`, exclusivo de Super Administrador.
 *
 * ------------------------------------------------------------------------
 * EL DEFAULT Y EL CERO
 * ------------------------------------------------------------------------
 *
 * DEFAULT 1: es lo pedido y ademas el error conservador. Si mañana aparece otra
 * forma de crear cuentas, empieza acotada en vez de empezar sin techo.
 *
 * El 0 significa SIN TOPE y no "ninguna VM", siguiendo la convencion que ya usan
 * `promo_codes.max_uses`, `min_topup_credits` y `max_topup_credits` -- la misma que
 * el frontend rotula "0 = sin limite". Que el cero apague la regla en vez de
 * volverla maxima importa: el valor por omision de un campo numerico vaciado es 0,
 * y con la otra lectura vaciar el campo dejaria el panel sin poder crear una sola
 * VM.
 *
 * No hace falta backfill. La fila `id = 1` toma el DEFAULT del ALTER TABLE, y ese
 * default ES la politica que queremos: a diferencia de `cuentas_trial`, aca no hay
 * dos poblaciones que distinguir -- hay una sola fila y su valor nuevo es el
 * correcto.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.integer('trial_max_vms').unsigned().notNullable().defaultTo(1)
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('app_settings', (t) => {
    t.dropColumn('trial_max_vms')
  })
}
