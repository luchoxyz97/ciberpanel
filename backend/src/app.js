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
/**
 * El cuerpo maximo: 1 MB en TODA la API, salvo las dos rutas que reciben
 * adjuntos de soporte.
 *
 * Los adjuntos viajan como data-URL adentro del JSON (ver
 * `services/supportAttachments.js`), y desde que se aceptan documentos -- un PDF
 * o un ZIP no se pueden recomprimir en el navegador como una captura-- ya no
 * entran en 1 MB.
 *
 * Subir el limite global habria sido una linea menos y bastante peor: cada
 * endpoint que recibe JSON pasaria a poder bufferear 8 MB en memoria por
 * peticion, con `express.json()` acumulando el cuerpo entero antes de que
 * ninguna validacion llegue a mirarlo. El costo se paga solo donde hace falta.
 *
 * `client_max_body_size` de nginx tiene que acompañar: si el que corta es nginx,
 * la respuesta es una pagina HTML y el cliente la muestra como "UNKNOWN".
 */
const RUTAS_CON_ADJUNTOS = /^\/api\/support\/tickets(\/\d+\/messages)?\/?$/
const jsonNormal = express.json({ limit: '1mb' })
const jsonConAdjuntos = express.json({ limit: '8mb' })

app.use((req, res, next) => {
  const grande = req.method === 'POST' && RUTAS_CON_ADJUNTOS.test(req.path)
  return (grande ? jsonConAdjuntos : jsonNormal)(req, res, next)
})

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

// Los que emiten correo o crean cuentas, con topes bajos.
//
// El limite por IP no alcanza por si solo y por eso hay un segundo tope POR
// CUENTA en `authTokens.issue`: quien rota direcciones puede inundar el buzon de
// una victima con correos de "recuperá tu contraseña" sin repetir IP nunca.
// Este freno acota el volumen; aquel acota el daño a una persona concreta.
app.use('/api/auth/register', limiter(5))
app.use('/api/auth/verify/resend', limiter(5))
app.use('/api/auth/forgot', limiter(5))
// Mas holgados: consumen un token que ya tienen, no lo piden. Un tope bajo acá
// castigaria a quien se equivoca de contraseña al elegir la nueva.
app.use('/api/auth/reset', limiter(20))
app.use('/api/auth/password', limiter(20))
// Manda un correo de verdad, de forma sincrona y con el servidor SMTP del otro
// lado. Cinco por ventana es de sobra para diagnosticar.
app.use('/api/settings/smtp/test', limiter(5))
// El unico endpoint del panel que escribe cientos de KB por llamada. No es un
// riesgo de credenciales sino de volumen: sin tope, subir la foto en un bucle
// llena la tabla.
app.use('/api/auth/me/avatar', limiter(30))
// Los tickets exigen sesion, asi que no llevan captcha -- quien spamea ya tuvo
// que registrarse--, pero si un tope: aceptan 20.000 caracteres y adjuntos en
// base64, o sea que es el otro endpoint que se mide en volumen y no en
// credenciales. Alcanza a los mensajes de un ticket ademas del alta, que es
// donde de verdad se puede insistir.
app.use('/api/support/tickets', limiter(60))
// El webhook es el unico endpoint publico que mueve dinero. El tope es alto
// porque Mercado Pago reintenta por diseño y cortarle los avisos legitimos
// dejaria pagos sin acreditar; lo que acota es la inundacion.
app.use('/api/payments/webhook', limiter(300))
// El canje quema un codigo si acierta, asi que probar a ciegas tiene que costar.
app.use('/api/promo-codes/redeem', limiter(10))

app.get('/api/health', asyncHandler(async (req, res) => {
  await db.raw('SELECT 1')
  return ok(res, { status: 'ok', env: config.env, database: 'up' })
}))

// Es el unico endpoint de la API que se sirve SIN sesion ademas de
// `/settings/public` y `/health`, y esta explicado en su propio archivo: un
// `<img>` no manda el header Authorization. La clave de 128 bits es lo que hace
// las veces de autorizacion.
app.use('/api/avatars', require('./routes/avatars'))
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
// Recarga de saldo con pasarela de pago. Aparte de `/api/billing`, que es el
// saldo YA existente y sus movimientos: aca hay un tercero de por medio, una
// maquina de estados propia y un webhook publico.
app.use('/api/payments', require('./routes/payments'))
app.use('/api/ip-pool', require('./routes/ipPool'))
// Capacidad del host. Aparte de `/api/settings` aunque los topes sean un ajuste:
// lo que devuelve es sobre todo estado medido -- cuanto hierro hay y cuanto esta
// comprometido--, y lo consulta el asistente de alta con `vms.create`, no el
// superadmin. Meterlo en settings obligaria a abrirle ese router a todos.
app.use('/api/host', require('./routes/host'))
app.use('/api/vms', require('./routes/vms'))
app.use('/api/network/bridges', require('./routes/networkBridges'))
app.use('/api/network', require('./routes/network'))
app.use('/api/vpn', require('./routes/vpn'))
// Aparte de `/api/vpn` aunque se le parezca en la forma: la VPN deja entrar a
// una PERSONA desde afuera y esto deja que dos MAQUINAS del panel se hablen
// entre ellas. Montarlas juntas invitaria a compartir permisos y validaciones
// que no significan lo mismo.
app.use('/api/vpc', require('./routes/vpc'))
// Aparte de `/api/billing` aunque lea sus precios: un presupuesto no mueve saldo
// ni cobra nada. Es un documento con su propio ciclo de vida (se arma, se
// guarda, se baja en PDF, se borra), y colgarlo de la ruta de facturacion lo
// mezclaria con los endpoints que si tocan el dinero de una cuenta.
app.use('/api/quotes', require('./routes/quotes'))
app.use('/api/support', require('./routes/support'))
app.use('/api/audit', require('./routes/audit'))
// `settings` monta su propia autenticacion adentro: `GET /settings/public` es
// anonimo a proposito -- la pantalla de login necesita el nombre del panel antes
// de que exista un token-- y el resto exige superadmin.
app.use('/api/settings', require('./routes/settings'))

app.use(notFoundHandler)
app.use(errorHandler)

module.exports = app
