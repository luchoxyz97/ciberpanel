'use strict'

const express = require('express')
const helmet = require('helmet')
const cors = require('cors')
const rateLimit = require('express-rate-limit')

const config = require('./config')
const db = require('./db/knex')
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler')
const { asyncHandler, ok } = require('./utils/http')

const app = express()

// Detras de nginx local (vms./api-vms.luchoxyz97.com) ademas de la LAN directa.
// 'loopback' confia el X-Forwarded-For solo cuando el hop inmediato es 127.0.0.1
// (nginx en esta misma maquina) -- un origen externo no puede falsearlo.
app.set('trust proxy', 'loopback')
app.disable('x-powered-by')

app.use(helmet())
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || config.corsOrigins.includes(origin)) return cb(null, true)
    cb(new Error(`Origen no permitido: ${origin}`))
  },
  credentials: true
}))
app.use(express.json({ limit: '1mb' }))

function limiter (max) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message: 'Demasiados intentos, espera unos minutos' } }
  })
}

// Solo se limitan los endpoints que verifican credenciales. `/auth/me` y
// `/auth/logout` quedan afuera a proposito: el frontend consulta /me en cada
// carga de pagina, y meterlo bajo el limite del login dejaria fuera a usuarios
// legitimos. El refresh es mas holgado porque el access token dura 15 minutos y
// cada pestana abierta renueva por su cuenta.
app.use('/api/auth/login', limiter(20))
app.use('/api/auth/refresh', limiter(120))

app.get('/api/health', asyncHandler(async (req, res) => {
  await db.raw('SELECT 1')
  return ok(res, { status: 'ok', env: config.env, database: 'up' })
}))

app.use('/api/auth', require('./routes/auth'))
// Expone /api/roles y /api/permissions; aplica authenticate por ruta para no
// interceptar las URLs inexistentes bajo /api (ver comentario en el router).
app.use('/api', require('./routes/roles'))
app.use('/api/users', require('./routes/users'))
app.use('/api/templates', require('./routes/templates'))
app.use('/api/plans', require('./routes/plans'))
app.use('/api/billing', require('./routes/billing'))
app.use('/api/ip-pool', require('./routes/ipPool'))
app.use('/api/vms', require('./routes/vms'))
app.use('/api/network/bridges', require('./routes/networkBridges'))
app.use('/api/network', require('./routes/network'))
app.use('/api/vpn', require('./routes/vpn'))
app.use('/api/audit', require('./routes/audit'))
// `settings` monta su propia autenticacion adentro: `GET /settings/public` es
// anonimo a proposito -- la pantalla de login necesita el nombre del panel antes
// de que exista un token-- y el resto exige superadmin.
app.use('/api/settings', require('./routes/settings'))

app.use(notFoundHandler)
app.use(errorHandler)

module.exports = app
