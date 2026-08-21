'use strict'

/**
 * Armar una plantilla deja de ser una tarea de consola del host.
 *
 * ---------------------------------------------------------------------------
 * QUE PROBLEMA RESUELVE
 * ---------------------------------------------------------------------------
 *
 * Hasta aca una plantilla se armaba AFUERA del panel: `templates/fetch-linux.sh`
 * o `make-unattend.sh` + `build-windows.sh`, despues un `mv` a
 * `/var/lib/libvirt/templates`, despues editar `seeds/03_os_templates.js` y
 * correr el seed. La pantalla «Plantillas -> Nueva» existia, pero lo unico que
 * hacia era guardar una fila con un `image_path` TIPEADO A MANO: el archivo
 * tenia que estar puesto de antemano por alguien con shell en el host.
 *
 * Eso alcanzaba para cinco plantillas. No alcanza para un CATALOGO -- Windows 7,
 * 8.1, 10, 11, Server, Debian, Mint --, que es lo que hace vendible al panel.
 *
 * ---------------------------------------------------------------------------
 * POR QUE UNA TABLA Y NO UN CAMPO EN `os_templates`
 * ---------------------------------------------------------------------------
 *
 * Porque la fila de `os_templates` recien existe cuando el trabajo TERMINO, y
 * lo que hay que seguir es justamente el rato en que todavia no existe. Una
 * publicacion tarda minutos (`qemu-img convert` de 12 GB) y este panel se
 * administra desde el telefono: la pantalla se bloquea, el navegador se duerme y
 * la conexion se corta. El trabajo no puede vivir en el request, y esta fila es
 * lo que sobrevive a todo eso y permite volver a mirar desde otro dispositivo.
 *
 * Es la misma separacion que ya hace `vms.last_known_state = 'provisioning'`
 * frente a la VM en si: el estado de la OPERACION no es un atributo del
 * RESULTADO.
 *
 * ---------------------------------------------------------------------------
 * POR QUE `kind` DESDE EL PRINCIPIO
 * ---------------------------------------------------------------------------
 *
 * Hay dos trabajos que terminan en el mismo lugar. `publicacion` convierte una
 * VM ya instalada en plantilla; `build_windows` (Fase 2) instala Windows solo y
 * despues ENTRA al mismo pipeline. Comparten barra, errores, recuperacion al
 * arrancar y la regla de "uno a la vez", asi que separarlos en dos tablas seria
 * duplicar las cinco cosas para distinguir dos.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

const ESTADOS = [
  'instalando',   // Fase 2: Windows se esta instalando solo
  'preparando',   // resolviendo rutas, limpiando restos de un intento anterior
  'convirtiendo', // qemu-img convert: la fase larga
  'sellando',     // virt-sysprep sobre la COPIA
  'publicando',   // rename atomico + alta en os_templates
  'listo',
  'error'
]

exports.up = async function up (knex) {
  await knex.schema.createTable('template_builds', (t) => {
    t.increments('id').primary()
    t.enu('kind', ['publicacion', 'build_windows']).notNullable().defaultTo('publicacion')

    // SET NULL y no CASCADE: si la VM de origen se borra, el registro de que
    // esta plantilla salio de ella sigue siendo la respuesta a "de donde vino".
    t.integer('vm_id').unsigned().nullable()
      .references('id').inTable('vms').onDelete('SET NULL')
    t.integer('template_id').unsigned().nullable()
      .references('id').inTable('os_templates').onDelete('SET NULL')
    t.integer('created_by').unsigned().nullable()
      .references('id').inTable('users').onDelete('SET NULL')

    t.enu('state', ESTADOS).notNullable().defaultTo('preparando')
    t.tinyint('percent').unsigned().notNullable().defaultTo(0)
    t.string('detail', 255).nullable()
    // `text` y no `string`: un stderr de qemu-img o virt-sysprep no entra en 255
    // y truncarlo se lleva justo la linea que explica el fallo.
    t.text('error').nullable()

    t.string('image_path', 512).nullable()
    t.bigInteger('size_bytes').unsigned().nullable()
    // Lo que se pidio, tal cual. Sirve para reintentar sin volver a completar el
    // formulario y para saber, meses despues, con que parametros salio la imagen.
    t.json('params').nullable()

    t.timestamp('started_at').notNullable().defaultTo(knex.fn.now())
    t.timestamp('finished_at').nullable()

    // El indice que importa: "hay algo corriendo?" se pregunta en cada preflight
    // -- es un solo NVMe y dos conversiones a la vez se pelean por el -- y en el
    // banner de la pantalla de plantillas, que sondea cada pocos segundos.
    t.index('state')
    t.index('vm_id')
  })

  await knex.raw(`ALTER TABLE template_builds CONVERT TO CHARACTER SET ${CHARSET} COLLATE ${COLLATE}`)
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('template_builds')
}
