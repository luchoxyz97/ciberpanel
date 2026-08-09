'use strict'

/**
 * Alinea `refresh_tokens.expires_at` con la hora de la base.
 *
 * La columna se venia escribiendo con un `Date` de JS. Con `timezone: 'Z'` en la
 * conexion y `time_zone = SYSTEM` en MariaDB sobre un host en UTC-3, ese valor
 * vuelve intacto al leerlo desde JS pero queda tres horas adelantado para SQL,
 * que es quien lo compara en `pruneExpired`. Desde ahora se escribe con
 * `NOW() + INTERVAL`, asi que las filas viejas hay que traerlas a la misma
 * escala.
 *
 * El desfasaje NO se hardcodea en -3: se lee de la propia sesion. Si algun dia
 * el host cambia de huso --o se le pone DST-- una constante en el codigo
 * quedaria mintiendo en silencio, que es exactamente la clase de bug que esta
 * migracion viene a cerrar.
 *
 * Efecto practico: los tokens vigentes vencen hasta tres horas antes de lo que
 * decia su fila. Con un TTL de 30 dias eso es 0,4 % de la vida del token, y la
 * rotacion emite uno nuevo en cada renovacion, asi que nadie pierde la sesion.
 */

async function offsetSegundos (knex) {
  const [filas] = await knex.raw('SELECT TIMESTAMPDIFF(SECOND, NOW(), UTC_TIMESTAMP()) AS off')
  return Number(filas[0].off) || 0
}

exports.up = async function up (knex) {
  const off = await offsetSegundos(knex)
  if (off === 0) return // la base ya corre en UTC: no hay nada que corregir

  await knex('refresh_tokens').update({
    expires_at: knex.raw('expires_at - INTERVAL ? SECOND', [off])
  })
}

exports.down = async function down (knex) {
  const off = await offsetSegundos(knex)
  if (off === 0) return

  await knex('refresh_tokens').update({
    expires_at: knex.raw('expires_at + INTERVAL ? SECOND', [off])
  })
}
