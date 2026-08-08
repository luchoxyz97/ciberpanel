'use strict'

const crypto = require('node:crypto')
const bcrypt = require('bcrypt')

const EMAIL = process.env.SUPERADMIN_EMAIL || 'lucianoahelguero@gmail.com'

/**
 * Crea el Super Administrador inicial con una contrasena aleatoria que se
 * imprime una unica vez. Si ya existe un usuario con rol superadmin no hace
 * nada, para que reejecutar los seeds no rote la credencial en uso.
 */
exports.seed = async function seed (knex) {
  const role = await knex('roles').where({ slug: 'superadmin' }).first()
  if (!role) throw new Error('Falta el rol superadmin: correr antes 01_roles_permissions')

  const existing = await knex('users').where({ role_id: role.id }).first()
  if (existing) {
    console.log(`[seed] superadmin ya existe (${existing.email}), no se toca`)
    return
  }

  // 24 bytes en base64url -> 32 caracteres sin ambiguedades de escapado.
  const password = crypto.randomBytes(24).toString('base64url')
  const passwordHash = await bcrypt.hash(password, 12)

  await knex('users').insert({
    email: EMAIL,
    password_hash: passwordHash,
    full_name: 'Super Administrador',
    role_id: role.id,
    status: 'active',
    credits: 0
  })

  console.log('\n' + '='.repeat(64))
  console.log('  SUPER ADMINISTRADOR CREADO — guardá esta contraseña ahora')
  console.log(`  email:      ${EMAIL}`)
  console.log(`  contraseña: ${password}`)
  console.log('  No se vuelve a mostrar.')
  console.log('='.repeat(64) + '\n')
}
