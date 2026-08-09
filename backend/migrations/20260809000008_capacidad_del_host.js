'use strict'

/**
 * Topes de capacidad del host, en una fila unica (id = 1).
 *
 * ------------------------------------------------------------------------
 * POR QUE VUELVE A HABER UN TOPE
 * ------------------------------------------------------------------------
 *
 * `20260807000007_billing.js` borro `user_quotas` y dejo escrito que "lo que
 * limitaba a un usuario era `user_quotas`; ahora lo que lo limita es su saldo".
 * Eso sigue siendo cierto y no se toca: el saldo acota lo que una PERSONA puede
 * gastar.
 *
 * Lo que no acota es lo que la MAQUINA puede sostener. Son dos preguntas
 * distintas y hasta hoy solo se contestaba una: con saldo suficiente se podian
 * vender 400 vCPU y 900 GB de RAM sobre un host que tiene 32 y 186, y el panel
 * cobraba feliz por recursos que no existen. Esta tabla contesta la otra.
 *
 * ------------------------------------------------------------------------
 * LOS CUATRO NUMEROS, Y POR QUE ESTOS
 * ------------------------------------------------------------------------
 *
 * Medidos sobre el host real el 2026-08-09: 32 hilos, 190.858 MiB de RAM,
 * 3.665 GiB en el filesystem de `IMAGES_PATH`, con 12 vCPU / 16 GiB / 500 GiB
 * ya comprometidos por dos VMs.
 *
 *  - `max_vcpus = 48`. 32 hilos menos 8 reservados para el host, por 2 de
 *    sobresuscripcion. La CPU se reparte en el tiempo: agotarla degrada, no
 *    mata, y por eso es el unico de los tres que se sobresuscribe.
 *
 *  - `max_memory_mb = 155648` (152 GiB). **Sobresuscripcion 1,0, y no es una
 *    preferencia: este host no tiene swap.** Vender RAM que no existe hace que
 *    el OOM killer elija un proceso `qemu`, o sea que la VM de un cliente se
 *    cae de golpe y sin aviso. 186 GiB menos 32 reservados para el host,
 *    MariaDB, nginx, el backend y el cache de pagina del I/O de los qcow2 --
 *    que no es opcional: sin el, el disco de las VMs va al ritmo del NVMe crudo.
 *
 *  - `max_disk_gb = 3000`. Tambien 1,0. 3.665 menos 600 de reserva (plantillas,
 *    ISOs, base, logs y crecimiento), redondeado hacia abajo.
 *
 *  - `min_free_disk_gb = 300`. **Esta es distinta de las otras tres y es la
 *    mas importante.** Las tres de arriba miran lo PROMETIDO; esta mira el
 *    espacio realmente libre del filesystem.
 *
 * ------------------------------------------------------------------------
 * POR QUE EL DISCO NECESITA DOS GUARDAS Y NO UNA
 * ------------------------------------------------------------------------
 *
 * `diskImage.cloneFromTemplate` clona con backing file, asi que un qcow2 que
 * promete 200 GiB arranca ocupando megabytes y crece a medida que el huesped
 * escribe. Hoy las dos VMs del host prometen 500 GiB y ocupan 12.
 *
 * Esa diferencia se cierra sola con el tiempo, sin que nadie cree nada: el
 * consumo prometido es el techo al que tienden todos los discos. Entonces
 * `max_disk_gb` -- que suma promesas-- no alcanza para saber si HOY hay lugar, y
 * `min_free_disk_gb` -- que mira bytes reales-- no alcanza para saber si se puede
 * seguir prometiendo. Sacar cualquiera de las dos deja un agujero distinto.
 *
 * ------------------------------------------------------------------------
 * `enabled`
 * ------------------------------------------------------------------------
 *
 * Apaga el control sin borrar los numeros. Es exactamente lo que se necesita a
 * las tres de la mañana cuando un tope quedo mal puesto y hay que crear una VM
 * igual: sin esta columna, la salida seria poner los cuatro en un numero enorme
 * y despues no acordarse de cuales eran los buenos.
 */

exports.up = async function up (knex) {
  await knex.schema.createTable('capacity_settings', (t) => {
    t.increments('id').primary()
    t.boolean('enabled').notNullable().defaultTo(true)
    t.integer('max_vcpus').unsigned().notNullable().defaultTo(0)
    t.integer('max_memory_mb').unsigned().notNullable().defaultTo(0)
    t.integer('max_disk_gb').unsigned().notNullable().defaultTo(0)
    t.integer('min_free_disk_gb').unsigned().notNullable().defaultTo(0)
    t.timestamps(true, true)
  })

  await knex('capacity_settings').insert({
    id: 1,
    enabled: true,
    max_vcpus: 48,
    max_memory_mb: 155_648,
    max_disk_gb: 3000,
    min_free_disk_gb: 300
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('capacity_settings')
}
