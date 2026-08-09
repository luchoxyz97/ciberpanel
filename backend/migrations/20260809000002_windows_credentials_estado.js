'use strict'

/**
 * Resultado de la reconciliacion de credenciales de las VMs Windows.
 *
 * Por que hace falta persistirlo. `windowsCredentials.ensureCredentialsInBackground`
 * puede tardar hasta 9 minutos, o sea mucho despues de que el request del alta
 * termino, y su unico registro era un `console.log`. Mientras tanto el panel le
 * mostraba al usuario `initial_password` SIEMPRE, se hubiera aplicado o no.
 *
 * El resultado es el peor de los posibles: el usuario copia y guarda una
 * contrasena que en el huesped no existe, y descubre que no entra cuando ya no
 * hay forma de recuperarla -- no se persiste, a proposito. El unico lugar donde
 * estaba la verdad era `journalctl`, que el usuario no ve.
 *
 * Aca va solo el VEREDICTO, nunca la contrasena: `secretBox` declara que el panel
 * no guarda credenciales recuperables y eso no cambia.
 *
 * Los estados:
 *   pendiente  - VM Windows recien creada, la reconciliacion todavia corre.
 *   inyectada  - el host escribio la credencial en el disco antes del primer
 *                arranque (camino offline). Lo sabe el host, sin preguntarle al
 *                huesped.
 *   aplicada   - el guest agent VERIFICO que la contrasena entro y que la cuenta
 *                quedo habilitada. Son dos hechos distintos: en los SKU cliente
 *                de Windows la cuenta Administrator llega deshabilitada.
 *   sin-agente - el qemu-guest-agent no contesto dentro del plazo.
 *   fallo      - corrio y no logro dejar la cuenta utilizable.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.enu('windows_credentials_status',
      ['pendiente', 'inyectada', 'aplicada', 'sin-agente', 'fallo'],
      { useNative: false }).nullable().after('os_detected_at')
    // El motivo en texto, para poder decirle al usuario algo mejor que "fallo".
    t.string('windows_credentials_detail', 255).nullable().after('windows_credentials_status')
    t.timestamp('windows_credentials_at').nullable().after('windows_credentials_detail')
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('vms', (t) => {
    t.dropColumn('windows_credentials_status')
    t.dropColumn('windows_credentials_detail')
    t.dropColumn('windows_credentials_at')
  })
}
