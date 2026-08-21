'use strict'

const crypto = require('node:crypto')

const db = require('../db/knex')
const config = require('../config')
const mailer = require('./mailer')
const mailQueue = require('./mailQueue')
const { ApiError } = require('../utils/errors')

/**
 * Enlaces de un solo uso para entrar sin contraseña.
 *
 * ------------------------------------------------------------------------
 * PEDIR UN ENLACE CONTESTA SIEMPRE LO MISMO
 * ------------------------------------------------------------------------
 *
 * Con correo conocido o desconocido, la respuesta es identica: "si esa direccion
 * existe, te mandamos el enlace". Es la misma politica anti-enumeracion que ya
 * tiene `POST /auth/register` en este repo, y por el mismo motivo: si la
 * respuesta cambiara, cualquiera podria averiguar quien tiene cuenta probando
 * direcciones.
 *
 * Y no alcanza con el texto. El trabajo pesado --- crear la cuenta, generar el
 * token, encolar el correo --- va DESPUES de contestar, porque si no la
 * diferencia de tiempo delata lo mismo que el mensaje callaba. Es exactamente lo
 * que ya hace `enSegundoPlano` en `routes/auth.js`, donde se midieron 1,9 ms
 * contra 16 ms.
 *
 * ------------------------------------------------------------------------
 * EL PEDIDO CREA LA CUENTA
 * ------------------------------------------------------------------------
 *
 * No hay registro aparte. Alguien que da su correo por primera vez queda con
 * cuenta creada y sin contraseña: `password_hash` recibe 32 bytes al azar que
 * nadie conoce ni guarda, igual que las cuentas migradas del panel. La columna
 * es NOT NULL y una cadena fija seria la misma para todos.
 *
 * Que el pedido cree la cuenta es lo que borra el paso de "registrarse", que es
 * donde se pierde a la gente. La cuenta no vale nada hasta que alguien entra con
 * el enlace, asi que crearla de mas no abre ningun riesgo.
 */

/** Quince minutos: lo que tarda alguien en abrir el correo, con margen. */
const VIGENCIA_MS = 15 * 60 * 1000

function hashDe (token) {
  return crypto.createHash('sha256').update(token).digest('hex')
}

/**
 * Genera y manda un enlace. NUNCA lanza por un correo desconocido.
 *
 * Devuelve el token en desarrollo --- para poder probar sin servidor de correo
 * --- y `null` en produccion. Es la unica concesion, y va atada a `NODE_ENV`
 * porque el dia que se filtre en produccion, el enlace deja de ser secreto.
 */
async function pedir (email, { ip = null } = {}) {
  const normalizado = String(email || '').trim().toLowerCase()
  if (!normalizado || !normalizado.includes('@')) {
    throw ApiError.badRequest('Escribí un correo válido')
  }

  let usuario = await db('users').whereRaw('LOWER(email) = ?', [normalizado]).first()
  if (!usuario) {
    const bcrypt = require('bcrypt')
    const [id] = await db('users').insert({
      email: normalizado,
      full_name: normalizado.split('@')[0],
      // Un hash que nadie puede satisfacer, distinto para cada cuenta. Ver la
      // cabecera y `scripts/migrar-usuarios-del-panel.js`.
      password_hash: await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10),
      role_id: 1,
      status: 'active',
      // Verificado por construccion: la unica forma de entrar es abrir el enlace
      // que llego a esa casilla, asi que llegar adentro YA prueba el correo. Un
      // paso de verificacion aparte pediria dos veces lo mismo.
      email_verified_at: db.fn.now()
    })
    usuario = await db('users').where({ id }).first()
  }

  if (usuario.status !== 'active') {
    // Se corta en silencio: decir "tu cuenta está suspendida" a quien solo puso
    // un correo delataria que la cuenta existe.
    return null
  }

  const token = crypto.randomBytes(32).toString('base64url')
  await db('enlaces_magicos').insert({
    user_id: usuario.id,
    token_hash: hashDe(token),
    expira_at: new Date(Date.now() + VIGENCIA_MS),
    ip_origen: ip
  })

  const url = `${config.mail.panelPublicUrl || ''}/entrar/${token}`
  if (mailer.isConfigured()) {
    await mailQueue.enqueue({
      userId: usuario.id,
      to: usuario.email,
      templateKey: 'auth.magicLink',
      locale: usuario.locale || 'es',
      variables: { full_name: usuario.full_name, url, minutos: String(VIGENCIA_MS / 60000) }
    }).catch((err) => console.error(`[enlace] no se pudo encolar el correo: ${err.message}`))
  } else {
    // Sin correo configurado el enlace no llega a ningun lado. Se dice fuerte en
    // el log en vez de fallar en silencio: es un panel que no deja entrar a
    // nadie, y el sintoma --- "no me llega el mail" --- no apunta a la causa.
    console.warn(`[enlace] SIN CORREO CONFIGURADO. Enlace para ${usuario.email}: ${url}`)
  }

  return config.env === 'production' ? null : token
}

/**
 * Canjea un enlace. Un solo uso, y el uso se marca ANTES de devolver nada.
 *
 * El `UPDATE ... WHERE used_at IS NULL` es lo que hace que sea de un solo uso de
 * verdad: dos pedidos simultaneos con el mismo token --- el cliente de correo
 * que precarga la URL, el usuario que toca dos veces --- afectan uno una fila y
 * el otro cero. Comprobar y despues marcar dejaria pasar los dos.
 */
async function canjear (token) {
  if (!token) throw ApiError.badRequest('Falta el enlace')
  const hash = hashDe(token)

  const afectadas = await db('enlaces_magicos')
    .where({ token_hash: hash })
    .whereNull('used_at')
    .where('expira_at', '>', db.fn.now())
    .update({ used_at: db.fn.now(), updated_at: db.fn.now() })

  if (!afectadas) {
    // Un solo mensaje para las tres causas --- no existe, ya se uso, vencio ---
    // porque distinguirlas le diria a quien prueba tokens al azar cuando acerto
    // uno que existia.
    throw ApiError.badRequest('Ese enlace ya no sirve. Pedí uno nuevo.')
  }

  const fila = await db('enlaces_magicos').where({ token_hash: hash }).first()
  const usuario = await db('users').where({ id: fila.user_id }).first()
  if (!usuario || usuario.status !== 'active') throw ApiError.forbidden('Esa cuenta no está activa')
  return usuario
}

/** Saca los vencidos. Se corre desde el barrido que ya existe. */
async function purgar () {
  return db('enlaces_magicos')
    .where('expira_at', '<', db.raw('DATE_SUB(NOW(), INTERVAL 1 DAY)'))
    .del()
}

module.exports = { pedir, canjear, purgar, VIGENCIA_MS }
