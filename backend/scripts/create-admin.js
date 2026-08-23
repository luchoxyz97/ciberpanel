#!/usr/bin/env node
'use strict'

/**
 * Crea (o repara) el primer Super Administrador.
 *
 * Existe por un problema de huevo y gallina: todos los ABMs del panel exigen
 * estar autenticado, asi que en una instalacion nueva no hay forma de crear el
 * primer usuario desde la propia interfaz. Este script es la unica puerta, y por
 * eso NO corre solo: no es un seed, hay que invocarlo a mano.
 *
 * Es idempotente y seguro de reejecutar:
 *   - si el email no existe, lo crea como superadmin;
 *   - si existe, le cambia la contraseña y se asegura de que sea superadmin
 *     -- que es exactamente lo que hace falta cuando alguien se queda afuera.
 *
 * Uso:
 *   node scripts/create-admin.js --email alguien@ejemplo.com
 *   node scripts/create-admin.js --email alguien@ejemplo.com --password 'Secreta123'
 *   node scripts/create-admin.js --email alguien@ejemplo.com --name 'Nombre Visible'
 *
 * Sin `--password` genera una al azar y la imprime UNA sola vez: la base guarda
 * solo el hash, asi que no hay forma de volver a mostrarla.
 */

const crypto = require('node:crypto')
const bcrypt = require('bcrypt')

const db = require('../src/db/knex')

function arg (nombre) {
  const i = process.argv.indexOf(`--${nombre}`)
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null
}

/**
 * Contraseña legible pero no adivinable. Se evitan los caracteres que se
 * confunden al leerlos de una pantalla (O/0, l/1) porque esta se transcribe a
 * mano mas veces de las que uno quisiera.
 */
function generarPassword () {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  return Array.from(crypto.randomBytes(20)).map((b) => abc[b % abc.length]).join('')
}

async function main () {
  const email = arg('email')
  if (!email || !email.includes('@')) {
    console.error('Uso: node scripts/create-admin.js --email <email> [--password <clave>]')
    process.exit(1)
  }

  const rol = await db('roles').where({ slug: 'superadmin' }).first()
  if (!rol) {
    console.error('No existe el rol "superadmin". ¿Corriste las migraciones y los seeds? (npx knex migrate:latest && npx knex seed:run)')
    process.exit(1)
  }

  const password = arg('password') || generarPassword()
  const hash = await bcrypt.hash(password, 12)
  const existente = await db('users').where({ email }).first()

  if (existente) {
    await db('users').where({ id: existente.id }).update({
      password_hash: hash,
      role_id: rol.id,
      status: 'active',
      updated_at: db.fn.now()
    })
    // Las sesiones abiertas con la contraseña vieja dejan de valer: si se llego
    // aca por una credencial comprometida, dejarlas vivas anularia el cambio.
    await db('refresh_tokens').where({ user_id: existente.id }).del().catch(() => {})
    console.log(`\nUsuario ${email} actualizado: ahora es Super Administrador y su contraseña fue reemplazada.`)
  } else {
    await db('users').insert({
      email,
      // `full_name` es NOT NULL sin default. Se cae a la parte local del email
      // en vez de pedirlo: es un dato cosmetico y frenar la creacion del PRIMER
      // usuario por un nombre para mostrar seria absurdo. Se cambia despues
      // desde el panel.
      full_name: arg('name') || email.split('@')[0],
      password_hash: hash,
      role_id: rol.id,
      status: 'active',
      // `minutos` y no `credits`: esa columna es del panel de hosting, de donde
      // salio este script. Aca el saldo se mide en MINUTOS de maquina, y con el
      // nombre viejo el insert se caia con «Unknown column» --- o sea que la
      // unica puerta para crear el primer administrador de una instalacion
      // nueva estaba rota, y solo se descubria al instalar.
      minutos: 0
    })
    console.log(`\nSuper Administrador creado: ${email}`)
  }

  if (!arg('password')) {
    console.log(`Contraseña: ${password}`)
    console.log('\nGuardala ahora: la base almacena solo el hash y no se puede volver a mostrar.')
  }
  console.log()
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`\nError: ${err.message}\n`)
    process.exit(1)
  })
