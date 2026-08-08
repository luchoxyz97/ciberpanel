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

/**
 * Detras de nginx local (vms./api-vms.luchoxyz97.com) ademas de la LAN directa.
 *
 * Decia 'loopback', que confia el X-Forwarded-For solo cuando el hop inmediato es
 * 127.0.0.1 -- pero nginx hace `proxy_pass` a `BIND_ADDR:8080`, no a loopback,
 * porque el backend no escucha ahi. O sea que el XFF no se confiaba NUNCA y
 * `req.ip` era siempre la IP privada del host: las 463 filas que tenia
 * `audit_log` al detectarlo estaban todas con `192.168.15.2`.
 *
 * Lo que se rompia de verdad no era la bitacora sino el rate limit: como
 * `express-rate-limit` cuenta por `req.ip`, los 20 logins por 15 minutos eran un
 * cupo GLOBAL compartido, y veinte intentos fallidos dejaban afuera a todos.
 *
 * Confiar el hop de nginx solo es seguro junto con las dos mitades que estan del
 * otro lado, en `deploy/nginx/`: el XFF se PISA con `$remote_addr` (no se
 * acumula, asi que el cliente no puede inyectar una IP), y `$remote_addr` sale de
 * `CF-Connecting-IP` unicamente cuando la conexion viene de un rango de
 * Cloudflare (`conf.d/cloudflare-realip.conf`). Sin esas dos, esto seria peor que
 * lo que habia: cualquiera se saltearia el limite mandando un XFF a gusto.
 *
 * Se toma de `BIND_ADDR` y no de una constante para que siga valiendo en una
 * reinstalacion sobre otra maquina, donde la IP de la LAN es otra.
 */
app.set('trust proxy', ['loopback', config.server.bindAddr])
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
// Aparte de `/api/billing` aunque comparta el permiso `billing.manage`: es un
// ABM con su propio ciclo de vida (se listan, se crean, se borran), y colgarlo
// de la ruta de facturacion lo mezclaria con los endpoints de saldo, que no lo
// son. El CANJE no vive aca sino en el registro, ver `routes/promoCodes.js`.
app.use('/api/promo-codes', require('./routes/promoCodes'))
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
