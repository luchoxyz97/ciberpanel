'use strict'

/**
 * Tokens de un solo uso para verificar el correo y para recuperar la contraseña.
 *
 * Se llama `auth_tokens` y no `tokens` para no confundirse con las otras dos
 * cosas que este proyecto ya llama asi: `refresh_tokens`, que son sesiones, y
 * los vales efimeros en memoria de `services/consoleTickets.js`, que autentican
 * el WebSocket de la consola por 30 segundos.
 *
 * UN SOLO DISEÑO PARA LOS DOS FLUJOS, distinguidos por `purpose`. Verificar un
 * correo y resetear una contraseña tienen exactamente la misma forma -- un
 * secreto que viaja por mail, vence, y vale una sola vez-- y dos tablas gemelas
 * garantizarian que una de las dos se quede sin la proxima correccion.
 *
 * ------------------------------------------------------------------------
 * EL TOKEN LO GENERA NODE; LA BASE ES LA AUTORIDAD SOBRE SU VALIDEZ
 * ------------------------------------------------------------------------
 *
 * `crypto.randomBytes(32)` en base64url, y acá se guarda solo su **sha256**,
 * igual que `refresh_tokens.token_hash`: un volcado de la tabla no permite
 * hacerse pasar por nadie.
 *
 * Lo que NO hay que hacer es generarlo con SQL, aunque suene a "que lo genere la
 * base": `RAND()` no es un CSPRNG -- esta sembrado por conexion y es predecible--
 * y el `UUID()` de MariaDB es v1, o sea que lleva adentro la MAC del host y una
 * marca de tiempo: dos tokens emitidos con segundos de diferencia difieren en
 * poquisimos bits. Un token de reset predecible es una toma de cuenta.
 *
 * Lo que si decide la base es la VALIDEZ: `expires_at` se escribe con
 * `NOW() + INTERVAL` y se compara dentro de la consulta, nunca contra el reloj
 * de Node. MariaDB corre con `time_zone = SYSTEM` y el host esta en UTC-3, asi
 * que mezclar los dos relojes da 3 horas de diferencia -- este proyecto ya lo
 * pago dos veces, en la barra de progreso del alta y en el ciclo de cobro.
 *
 * Nota: `services/tokens.js` hace justo lo contrario (escribe `expires_at` desde
 * un Date de JS y compara en JS). No es un error suyo -- es autoconsistente,
 * escribe y lee por el mismo camino-- pero NO es el patron a copiar acá, y
 * tampoco hay que "arreglarlo" de paso: meterle una comparacion en SQL contra
 * una columna escrita desde JS es precisamente lo que introduce el desfasaje.
 */

const CHARSET = 'utf8mb4'
const COLLATE = 'utf8mb4_unicode_ci'

exports.up = async function up (knex) {
  await knex.schema.createTable('auth_tokens', (t) => {
    t.bigIncrements('id').primary()
    t.integer('user_id').unsigned().notNullable()
      .references('id').inTable('users').onDelete('CASCADE')
    t.enu('purpose', ['email_verify', 'password_reset'], { useNative: false }).notNullable()
    // sha256 en hexadecimal = 64 caracteres exactos. UNIQUE para que el lookup
    // por token sea una busqueda por indice y no un scan.
    t.string('token_hash', 64).notNullable().unique()
    t.timestamp('expires_at').notNullable()
    // Un solo uso: se marca en la MISMA transaccion que aplica el efecto del
    // token, con la fila tomada con `forUpdate()`. Dos clics simultaneos en el
    // enlace del correo son un caso real, no teorico.
    t.timestamp('used_at').nullable()
    t.string('requested_ip', 45).nullable()
    t.timestamp('created_at').notNullable().defaultTo(knex.fn.now())
    // Para el tope por cuenta (cuantos pidio en la ultima hora) y para invalidar
    // los hermanos al emitir uno nuevo.
    t.index(['user_id', 'purpose'])
    // Para la poda periodica.
    t.index('expires_at')
    t.charset(CHARSET)
    t.collate(COLLATE)
  })
}

exports.down = async function down (knex) {
  await knex.schema.dropTableIfExists('auth_tokens')
}
