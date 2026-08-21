'use strict'

/**
 * Trae las cuentas del panel de hosting a la base del ciber. Corre UNA vez.
 *
 * ------------------------------------------------------------------------
 * QUE VIAJA Y QUE NO
 * ------------------------------------------------------------------------
 *
 * Viaja la identidad: email, nombre, rol, estado, idioma, tema y las fechas.
 * Los `id` se conservan para que una cuenta sea la misma de los dos lados si
 * alguna vez hay que cruzar datos con la base vieja.
 *
 * NO viaja `password_hash`. El ciber entra por enlace magico: no hay
 * contraseña que migrar, y arrastrar el hash seria mudar un dato sensible que
 * no se va a usar nunca. La columna es NOT NULL, asi que cada cuenta recibe un
 * hash IMPOSIBLE de satisfacer -- 32 bytes al azar que nadie conoce ni guarda,
 * bcrypteados-- en vez de una cadena vacia o un valor fijo. Una cadena fija
 * seria la misma para todos y bastaria descubrirla una vez.
 *
 * NO viajan `credits` (todos arrancan en cero: el saldo del ciber es tiempo, no
 * credito, y los saldos del panel eran cero o fracciones despreciables) ni
 * `is_trial` ni `pending_promo_code_id`, que son conceptos del panel.
 *
 * ------------------------------------------------------------------------
 * ES IDEMPOTENTE
 * ------------------------------------------------------------------------
 *
 * Se puede correr dos veces sin duplicar: saltea los emails que ya estan. Eso
 * importa porque una migracion a mano se interrumpe, se corrige y se reintenta,
 * y la segunda corrida no tiene que romper lo que dejo la primera.
 *
 * Uso:
 *   OLD_DB_NAME=luchovm OLD_DB_USER=... OLD_DB_PASSWORD=... \
 *     node scripts/migrar-usuarios-del-panel.js [--aplicar]
 *
 * Sin `--aplicar` sólo muestra lo que haria.
 */

const crypto = require('node:crypto')
const bcrypt = require('bcrypt')
const knexFactory = require('knex')

const destino = require('../src/db/knex')
const config = require('../src/config')

const APLICAR = process.argv.includes('--aplicar')

const origen = knexFactory({
  client: 'mysql2',
  connection: {
    host: process.env.OLD_DB_HOST || config.db.host,
    port: Number(process.env.OLD_DB_PORT || config.db.port),
    user: process.env.OLD_DB_USER || 'luchovm',
    password: process.env.OLD_DB_PASSWORD || '',
    database: process.env.OLD_DB_NAME || 'luchovm',
    charset: 'utf8mb4',
    timezone: 'Z'
  }
})

/** Un hash que nadie puede satisfacer, distinto para cada cuenta. */
async function hashInutilizable () {
  return bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10)
}

async function main () {
  const cuentas = await origen('users')
    .select('id', 'email', 'full_name', 'role_id', 'status', 'locale', 'theme',
      'email_verified_at', 'last_login_at', 'created_at', 'updated_at')
    .orderBy('id')

  const yaEstan = new Set(
    (await destino('users').select('email')).map((u) => u.email.toLowerCase())
  )

  const nuevas = cuentas.filter((u) => !yaEstan.has(u.email.toLowerCase()))

  console.log(`en el panel: ${cuentas.length} | ya estaban: ${cuentas.length - nuevas.length} | a migrar: ${nuevas.length}`)
  for (const u of nuevas) console.log(`  #${u.id} ${u.email} (rol ${u.role_id}, ${u.status})`)

  if (!APLICAR) {
    console.log('\nEnsayo. Volvé a correrlo con --aplicar para escribir.')
    return
  }
  if (!nuevas.length) return

  const filas = []
  for (const u of nuevas) {
    filas.push({
      id: u.id,
      email: u.email,
      full_name: u.full_name,
      role_id: u.role_id,
      status: u.status,
      locale: u.locale,
      theme: u.theme,
      email_verified_at: u.email_verified_at,
      last_login_at: u.last_login_at,
      created_at: u.created_at,
      updated_at: u.updated_at,
      password_hash: await hashInutilizable(),
      credits: 0
    })
  }

  await destino.transaction(async (trx) => { await trx('users').insert(filas) })
  console.log(`\nmigradas ${filas.length} cuentas.`)
}

main()
  .catch((e) => { console.error('FALLO:', e.message); process.exitCode = 1 })
  .finally(async () => { await origen.destroy(); await destino.destroy() })
