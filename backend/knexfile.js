'use strict'

const config = require('./src/config')

/**
 * La base `luchovm` fue creada con COLLATE utf8_bin (utf8mb3, obsoleto), asi que
 * cada migracion declara utf8mb4 explicitamente en vez de heredar ese default.
 */
const base = {
  client: 'mysql2',
  connection: {
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    charset: 'utf8mb4',
    timezone: 'Z',
    supportBigNumbers: true,
    dateStrings: false
  },
  pool: { min: 2, max: 10 },
  migrations: { directory: './migrations', tableName: 'knex_migrations' },
  seeds: { directory: './seeds' }
}

module.exports = {
  development: base,
  production: { ...base, pool: { min: 2, max: 20 } }
}
