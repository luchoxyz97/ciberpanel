'use strict'

const express = require('express')
const bcrypt = require('bcrypt')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const tokens = require('../services/tokens')
const authTokens = require('../services/authTokens')
const userContext = require('../services/userContext')
const consoleTickets = require('../services/consoleTickets')
const mailer = require('../services/mailer')
const mailQueue = require('../services/mailQueue')
const promoCodes = require('../services/promoCodes')
const avatars = require('../services/avatars')
const audit = require('../middleware/audit')
const enlacesMagicos = require('../services/enlacesMagicos')
const { authenticate } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { requireCaptcha } = require('../middleware/captcha')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')
const { nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()

/** Mismo minimo que el alta por administrador (`routes/users.js`). */
const PASSWORD_MIN = 10
// Los mensajes de los schemas son CLAVES del catalogo: `validate` las traduce
// al idioma del pedido. Un texto suelto acá ganaria sobre el locale de zod y
// dejaria el error del campo en español dentro de una respuesta en ingles.
const passwordSchema = z.string().min(PASSWORD_MIN, 'errors.validation.passwordMin')

/**
 * El token de reCAPTCHA, opcional en TODOS los schemas.
 *
 * Quien lo vuelve obligatorio es `requireCaptcha`, y solo cuando hay claves
 * configuradas: un panel sin captcha tiene que seguir aceptando estos mismos
 * pedidos sin el campo. Declararlo igual es para que zod no lo borre al parsear
 * y para que el schema documente que la ruta lo acepta.
 */
const captchaToken = z.string().max(4096).optional()

const loginSchema = z.object({
  email: z.string().email('errors.validation.email'),
  password: z.string().min(1, 'errors.validation.passwordRequired'),
  captcha_token: captchaToken
})

const refreshSchema = z.object({
  refresh_token: z.string().min(1)
})

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email('errors.validation.email').max(190),
  password: passwordSchema,
  full_name: z.string().trim().min(1, 'errors.validation.nameRequired').max(128),
  locale: z.enum(['es', 'en']).optional(),
  // El tema que eligio en la barra de la pantalla de alta, para que la cuenta
  // nazca con la preferencia puesta en vez de con el default de la columna.
  //
  // Permisivo --un string y no un enum-- por el mismo motivo por el que la
  // columna es `varchar(32)` y no un ENUM (ver la migracion
  // `20260808000011_preferencias_de_usuario`): el catalogo de temas vive en el
  // frontend, y cerrar la lista aca obligaria a mantener sincronizados dos
  // archivos en dos lenguajes, con una migracion con lock cada vez que se agrega
  // un tema. Un id que el panel no conozca no rompe nada: `themeDef()` cae al
  // tema por defecto al pintar.
  theme: z.string().trim().min(1).max(32).optional(),
  promo_code: z.string().trim().max(32).optional(),
  captcha_token: captchaToken
})

const emailSchema = z.object({
  email: z.string().trim().toLowerCase().email('errors.validation.email').max(190),
  captcha_token: captchaToken
})

const tokenSchema = z.object({ token: z.string().min(1, 'errors.validation.tokenMissing') })

const resetSchema = z.object({
  token: z.string().min(1, 'errors.validation.tokenMissing'),
  password: passwordSchema
})

const changePasswordSchema = z.object({
  current_password: z.string().min(1, 'errors.validation.currentPasswordMissing'),
  new_password: passwordSchema
})

const updateMeSchema = nonEmptyPatch(z.object({
  full_name: z.string().trim().min(1).max(128).optional(),
  locale: z.enum(['es', 'en']).optional(),
  // Permisivo a proposito: el catalogo de temas vive en el frontend y una lista
  // cerrada acá obligaria a mantener sincronizados dos archivos en dos
  // lenguajes, con el resultado de que agregar un tema falle en el backend por
  // un motivo que nadie relaciona. Un id desconocido cae al tema por defecto al
  // pintar: una preferencia cosmetica no es un limite de seguridad.
  theme: z.string().trim().min(1).max(32).optional()
}))

const avatarSchema = z.object({
  // El limite del string acompaña al del binario (200 KB): base64 infla un 33 %,
  // y se corta ACA para no decodificar de gusto algo que ya se sabe que sobra.
  data_url: z.string().min(30).max(300_000)
})

async function loadUserForAuth (where) {
  return db('users')
    .join('roles', 'roles.id', 'users.role_id')
    .where(where)
    .select(
      'users.id', 'users.email', 'users.password_hash', 'users.full_name', 'users.status',
      'users.credits', 'users.locale', 'users.theme', 'users.avatar_key',
      'users.role_id', 'roles.slug as role_slug',
      'roles.name as role_name', 'roles.level as role_level'
    )
    .first()
}

/**
 * Usuario tal como lo consume el frontend.
 *
 * `permissions` es OBLIGATORIO aca: el panel decide que botones y que rutas
 * mostrar con `hasPermission()`, que lee este arreglo. Si `/login` o `/refresh`
 * lo omiten, el frontend guarda un usuario sin permisos y esconde TODA la UI de
 * administracion, incluso para un superadmin.
 *
 * Ese era un bug real y silencioso: el `AuthGuard` solo consulta `/auth/me`
 * cuando NO hay usuario en el store, asi que tras un login exitoso -- que si
 * dejaba usuario, pero sin permisos -- nunca llegaba a completarlos, y no habia
 * ningun error visible en ningun lado.
 *
 * La forma tiene que ser IDENTICA a la de `/auth/me` -- `role.level` incluido.
 * El panel siembra la caché de `/auth/me` con lo que devuelve el login para no
 * repetir el pedido, asi que cualquier campo que falte acá aparece como
 * `undefined` hasta la primera revalidacion, sin que nada avise.
 *
 * `permissions` se acepta ya resuelto (`req.user` los trae) para que `/me` pueda
 * pasar por aca en vez de repetir el objeto: eran DOS lugares que habia que
 * acordarse de tocar en cada campo nuevo, que es exactamente el problema que
 * este comentario advierte.
 */
async function publicUser (user) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    status: user.status,
    credits: Number(user.credits),
    locale: user.locale || 'es',
    theme: user.theme || 'gcp-light',
    avatar_key: user.avatar_key || null,
    role: { id: user.role_id, slug: user.role_slug, name: user.role_name, level: user.role_level },
    permissions: user.permissions || await userContext.permissionsForRole(user.role_id)
  }
}

// --- Registro publico -------------------------------------------------------

/**
 * Lista blanca de dominios de correo.
 *
 * Vacia significa **cualquier dominio**, no "ninguno": si borrar el campo matara
 * el registro, el sintoma seria un alta rota sin un solo mensaje que lo explique
 * y nadie relacionaria las dos cosas.
 */
function dominiosPermitidos (settings) {
  if (!settings || !settings.allowed_email_domains) return []
  return String(settings.allowed_email_domains)
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
}

function assertDominioPermitido (email, settings) {
  const lista = dominiosPermitidos(settings)
  if (!lista.length) return

  const dominio = String(email).slice(String(email).lastIndexOf('@') + 1).toLowerCase()
  if (lista.includes(dominio)) return

  // El mensaje LISTA los aceptados. Un "correo inválido" generico frente a un
  // `@miempresa.com` bien escrito es de los errores mas frustrantes que existen:
  // el usuario relee su direccion diez veces buscando un error que no esta ahi.
  throw ApiError.badRequestKey(
    'errors.auth.domainNotAllowed',
    { dominios: lista.join(', ') },
    [{ field: 'email', message: `Dominios aceptados: ${lista.join(', ')}` }]
  )
}

function enlace (ruta, token) {
  const base = config.mail.panelPublicUrl || ''
  return `${base}${ruta}?token=${encodeURIComponent(token)}`
}

/**
 * Corre una tarea DESPUES de haber contestado, sin bloquear la respuesta.
 *
 * Existe por la tercera fuga de enumeracion, la de la latencia. Medido acá: un
 * `POST /auth/forgot` sobre un correo inexistente contestaba en **1,9 ms** y
 * sobre uno real en **16 ms**, porque el segundo emite el token y encola el
 * correo -- cinco consultas de diferencia. Un 8x consistente se distingue con un
 * cronometro y sin ninguna herramienta especial.
 *
 * Igualar el trabajo de la otra rama seria fragil (habria que mantener la
 * simetria cada vez que una de las dos cambie). Sacar el trabajo de la respuesta
 * lo iguala por construccion: las dos ramas contestan lo mismo en el mismo
 * tiempo porque ninguna hace nada antes de contestar.
 *
 * De paso vuelve al endpoint inmune a una base o un SMTP lentos, que es la otra
 * mitad del mismo problema.
 *
 * Los errores se registran y se tragan: quien llama ya recibio su 200, y este es
 * el mismo contrato que `audit.record` y `mailQueue.enqueue`.
 */
function enSegundoPlano (etiqueta, fn) {
  Promise.resolve()
    .then(fn)
    .catch((err) => console.error(`[auth] ${etiqueta} fallo en segundo plano: ${err.message}`))
}

async function appSettings (trx = db) {
  return trx('app_settings').where({ id: 1 }).first()
}

/**
 * Registro publico.
 *
 * ------------------------------------------------------------------------
 * ANTI-ENUMERACION: TRES FUGAS Y HAY QUE CERRAR LAS TRES
 * ------------------------------------------------------------------------
 *
 * 1. **El cuerpo y el status**: siempre el mismo 200, exista o no la cuenta.
 * 2. **El efecto observable**: si el correo ya tiene cuenta se manda
 *    `register.exists` -- que ademas le avisa al dueño legitimo-- y no se toca
 *    NADA de la cuenta: ni la contraseña, ni el estado, ni el nombre.
 * 3. **La latencia, que es la que se olvida y es perfectamente medible.**
 *    `bcrypt.hash(pass, 12)` tarda ~250 ms; la rama "ya existe" responderia en
 *    ~5 ms. Con esa diferencia se enumeran cuentas con un cronometro y sin
 *    ninguna herramienta. Por eso en esa rama TAMBIEN se corre un hash y se
 *    descarta.
 *
 * El mismo criterio vale cuando `authTokens.issue` devuelve `null` por el tope
 * horario: la respuesta sigue siendo el 200 generico. Un 429 solo en ese caso
 * delataria que la cuenta existe.
 *
 * El orden de las compuertas tambien importa: el codigo promocional y el dominio
 * se validan ANTES de mirar si el correo existe, asi su rechazo no depende de la
 * existencia de la cuenta.
 */
router.post('/register', requireCaptcha('register'), validate(registerSchema), asyncHandler(async (req, res) => {
  const settings = await appSettings()
  if (!settings || !settings.registration_enabled) {
    throw ApiError.forbiddenKey('errors.auth.registrationClosed')
  }

  // Sin correo no hay verificacion posible, asi que no se crea nada: una cuenta
  // `pending` que nunca va a recibir su enlace queda muerta y ocupando el email.
  mailer.assertConfigured()

  const { email, password, full_name: fullName } = req.body
  const locale = req.body.locale || 'es'

  assertDominioPermitido(email, settings)
  const promoCodeId = await promoCodes.resolverParaRegistro(req.body.promo_code)

  const respuestaGenerica = { registered: true }

  const existente = await db('users').where({ email }).first()
  if (existente) {
    // Ver el punto 3 del encabezado: el hash se corre igual y se descarta.
    await bcrypt.hash(password, 12)

    await mailQueue.enqueue({
      userId: existente.id,
      to: existente.email,
      templateKey: 'register.exists',
      locale: existente.locale || locale,
      variables: {
        full_name: existente.full_name,
        login_url: `${config.mail.panelPublicUrl || ''}/login`,
        forgot_url: `${config.mail.panelPublicUrl || ''}/forgot`
      },
      dedupeHours: 1
    })

    await audit.record(req, { action: 'auth.register.duplicate', targetType: 'user', targetId: existente.id })
    return ok(res, respuestaGenerica)
  }

  const rolUsuario = await db('roles').where({ slug: 'user' }).first()
  if (!rolUsuario) throw new Error('Falta el rol "user" (¿corrió el seed de roles?)')

  const passwordHash = await bcrypt.hash(password, 12)

  const [userId] = await db('users').insert({
    email,
    password_hash: passwordHash,
    full_name: fullName,
    role_id: rolUsuario.id,
    // `pending` es lo que hace que el resto del sistema lo rechace sin tocar una
    // sola linea mas: el middleware, el login, el refresh, el corte de consolas
    // y los dos reconciliadores de VPN ya exigen `active`.
    status: 'pending',
    locale,
    // Spread condicional y no `theme: req.body.theme`: knex revienta con
    // "Undefined binding(s)" si el valor es `undefined`, y cuando el campo no
    // viene lo que se quiere es justamente el DEFAULT de la columna.
    ...(req.body.theme ? { theme: req.body.theme } : {}),
    credits: 0,
    pending_promo_code_id: promoCodeId
  })

  const emitido = await authTokens.issue(userId, authTokens.PURPOSES.VERIFY, { sourceIp: req.ip })
  if (emitido) {
    await mailQueue.enqueue({
      userId,
      to: email,
      templateKey: 'register.verify',
      locale,
      variables: {
        full_name: fullName,
        verify_url: enlace('/verify', emitido.token),
        expires_hours: String(Math.round(emitido.expiresInMinutes / 60))
      },
      expiresInMinutes: emitido.expiresInMinutes
    })
  }

  // Sin `details`: el token viaja en las variables y `redact()` es superficial,
  // asi que cualquier objeto que lo contenga terminaria entero en `audit_log`,
  // que lee cualquiera con `audit.read`.
  await audit.record(req, { action: 'auth.register', targetType: 'user', targetId: userId, details: { email } })
  return ok(res, respuestaGenerica)
}))

/**
 * Verifica el correo y activa la cuenta.
 *
 * **Solo activa si el estado es `pending`.** Si un administrador suspendio la
 * cuenta despues del alta, un enlace viejo NO puede resucitarla: seria un bypass
 * de la suspension a un clic de distancia.
 *
 * **No auto-loguea.** Devolver tokens de sesion desde un clic los deja en el
 * historial del navegador y en el `Referer` de cualquier recurso externo de la
 * pagina. El panel manda al login con el cartel de exito.
 */
router.post('/verify', validate(tokenSchema), asyncHandler(async (req, res) => {
  const resultado = await authTokens.consume(req.body.token, authTokens.PURPOSES.VERIFY, async (userId, trx) => {
    const user = await trx('users').where({ id: userId }).forUpdate().first()
    if (!user) throw ApiError.badRequest('La cuenta ya no existe')

    if (user.status === 'pending') {
      await trx('users').where({ id: userId }).update({
        status: 'active',
        email_verified_at: trx.fn.now(),
        updated_at: trx.fn.now()
      })
    } else if (!user.email_verified_at) {
      // Cuenta que ya no estaba `pending` (la activo un admin) pero que nunca
      // habia verificado: se deja constancia sin tocar el estado.
      await trx('users').where({ id: userId }).update({ email_verified_at: trx.fn.now() })
    }

    // El canje va EN ESTA transaccion, no despues: si fallara por afuera
    // quedaria una cuenta activada sin el saldo que se le prometio, y sin forma
    // de reintentarlo porque el token ya se consumio.
    //
    // Si el codigo se agoto o vencio mientras el usuario tardaba en abrir el
    // correo, `canjear` devuelve null y la cuenta se activa IGUAL: verificar es
    // un acto suyo y no puede quedar rehen de una campaña que termino.
    let promo = null
    if (user.pending_promo_code_id) {
      promo = await promoCodes.canjear(userId, user.pending_promo_code_id, trx)
      await trx('users').where({ id: userId }).update({ pending_promo_code_id: null })
    }

    return { userId, activada: user.status === 'pending', promo }
  })

  await audit.record(req, { action: 'auth.verify', targetType: 'user', targetId: resultado.userId, details: null })
  return ok(res, {
    verified: true,
    promo_credits: resultado.promo ? resultado.promo.credits : null,
    promo_code: resultado.promo ? resultado.promo.code : null
  })
}))

/** Reenvia el enlace de verificacion. Respuesta generica, como el registro. */
router.post('/verify/resend', requireCaptcha('resend'), validate(emailSchema), asyncHandler(async (req, res) => {
  const email = req.body.email
  const sourceIp = req.ip

  // Todo el trabajo va despues de responder: ver `enSegundoPlano`.
  enSegundoPlano('el reenvio de verificacion', async () => {
    if (!mailer.isConfigured()) return
    const user = await db('users').where({ email }).first()
    // Solo tiene sentido para una cuenta que sigue esperando: una activa no
    // necesita verificar nada y una suspendida no se destraba por acá.
    if (!user || user.status !== 'pending') return

    const emitido = await authTokens.issue(user.id, authTokens.PURPOSES.VERIFY, { sourceIp })
    if (!emitido) return

    await mailQueue.enqueue({
      userId: user.id,
      to: user.email,
      templateKey: 'register.verify',
      locale: user.locale || 'es',
      variables: {
        full_name: user.full_name,
        verify_url: enlace('/verify', emitido.token),
        expires_hours: String(Math.round(emitido.expiresInMinutes / 60))
      },
      expiresInMinutes: emitido.expiresInMinutes
    })
  })

  return ok(res, { sent: true })
}))

// --- Contraseñas ------------------------------------------------------------

/** Pide el enlace de recuperacion. Siempre 200, exista o no la cuenta. */
router.post('/forgot', requireCaptcha('forgot'), validate(emailSchema), asyncHandler(async (req, res) => {
  const email = req.body.email
  const sourceIp = req.ip
  // `audit.record` necesita `req`, pero solo lee `req.user` y `req.ip`: se le
  // pasa un objeto minimo para no retener el request entero despues de haber
  // respondido.
  const reqParaAudit = { user: null, ip: sourceIp }

  enSegundoPlano('la recuperacion de contraseña', async () => {
    if (!mailer.isConfigured()) return
    const user = await db('users').where({ email }).first()
    // Solo cuentas activas. Una `pending` recibe verificacion por su propio
    // camino, y resetear la contraseña de una suspendida no sirve para nada: no
    // va a poder entrar igual, y el correo la confundiria.
    if (!user || user.status !== 'active') return

    const emitido = await authTokens.issue(user.id, authTokens.PURPOSES.RESET, { sourceIp })
    if (!emitido) return

    await mailQueue.enqueue({
      userId: user.id,
      to: user.email,
      templateKey: 'password.reset',
      locale: user.locale || 'es',
      variables: {
        full_name: user.full_name,
        reset_url: enlace('/reset', emitido.token),
        expires_minutes: String(emitido.expiresInMinutes)
      },
      // Vencido el token, el correo ya no sirve: entregar un enlace muerto es
      // peor que no entregar nada, porque el usuario cree que el sistema falla.
      expiresInMinutes: emitido.expiresInMinutes
    })

    await audit.record(reqParaAudit, {
      action: 'auth.password.forgot', targetType: 'user', targetId: user.id, details: { email: user.email }
    })
  })

  return ok(res, { sent: true })
}))

/** Consume el token y cambia la contraseña. */
router.post('/reset', validate(resetSchema), asyncHandler(async (req, res) => {
  const passwordHash = await bcrypt.hash(req.body.password, 12)

  const userId = await authTokens.consume(req.body.token, authTokens.PURPOSES.RESET, async (uid, trx) => {
    await trx('users').where({ id: uid }).update({
      password_hash: passwordHash,
      updated_at: trx.fn.now()
    })
    return uid
  })

  // Los DOS, igual que la suspension de una cuenta: los refresh tokens y los
  // vales de consola. Sin el segundo queda una ventana en la que una consola
  // ya abierta sigue viva con la contraseña vieja -- ese bug ya se pago una vez.
  await tokens.revokeAllForUser(userId)
  consoleTickets.revokeForUser(userId)

  const user = await db('users').where({ id: userId }).first()
  await mailQueue.enqueue({
    userId,
    to: user.email,
    templateKey: 'password.changed',
    locale: user.locale || 'es',
    variables: { full_name: user.full_name, support_url: `${config.mail.panelPublicUrl || ''}/soporte` }
  })

  await audit.record(req, { action: 'auth.password.reset', targetType: 'user', targetId: userId, details: null })
  return ok(res, { reset: true })
}))

/**
 * Cambio de contraseña con la sesion abierta. **Este endpoint no existia**: el
 * unico camino era `PATCH /users/:id`, que exige `users.write`, o sea que un
 * usuario comun no podia cambiar la propia.
 *
 * Emite un refresh NUEVO y lo devuelve. Asi quien acaba de cambiarla no se
 * autoexpulsa de la sesion desde la que la cambio, pero todos sus otros
 * dispositivos si quedan afuera, que es el comportamiento esperado.
 *
 * **No devuelve un objeto `user`**: el docblock de `publicUser` explica por que
 * ninguna respuesta nueva debe tener forma de usuario.
 */
router.post('/password', authenticate, validate(changePasswordSchema), asyncHandler(async (req, res) => {
  // `req.user` viene de `userContext`, cuyo `USER_COLUMNS` no incluye
  // `password_hash` -- hay que releerlo.
  const fila = await db('users').where({ id: req.user.id }).select('password_hash', 'email', 'full_name', 'locale').first()

  const valida = await bcrypt.compare(req.body.current_password, fila.password_hash)
  if (!valida) {
    throw ApiError.badRequestKey('errors.auth.currentPasswordWrong', null, [
      { field: 'current_password', message: 'La contraseña actual no es correcta' }
    ])
  }

  if (await bcrypt.compare(req.body.new_password, fila.password_hash)) {
    throw ApiError.badRequestKey('errors.auth.samePassword', null, [
      { field: 'new_password', message: 'Tiene que ser distinta de la actual' }
    ])
  }

  const passwordHash = await bcrypt.hash(req.body.new_password, 12)
  await db('users').where({ id: req.user.id }).update({ password_hash: passwordHash, updated_at: db.fn.now() })

  await tokens.revokeAllForUser(req.user.id)
  consoleTickets.revokeForUser(req.user.id)

  const user = await loadUserForAuth({ 'users.id': req.user.id })
  const refresh = await tokens.issueRefreshToken(user.id, {
    userAgent: req.get('user-agent'),
    sourceIp: req.ip
  })

  await mailQueue.enqueue({
    userId: req.user.id,
    to: fila.email,
    templateKey: 'password.changed',
    locale: fila.locale || 'es',
    variables: { full_name: fila.full_name, support_url: `${config.mail.panelPublicUrl || ''}/soporte` }
  })

  await audit.record(req, { action: 'auth.password.change', targetType: 'user', targetId: req.user.id, details: null })
  return ok(res, {
    access_token: tokens.signAccessToken(user),
    refresh_token: refresh.token,
    refresh_expires_at: refresh.expiresAt
  })
}))

// --- Sesion -----------------------------------------------------------------

router.post('/login', requireCaptcha('login'), validate(loginSchema), asyncHandler(async (req, res) => {
  const { email, password } = req.body
  const user = await loadUserForAuth({ 'users.email': email })

  // Mismo mensaje para usuario inexistente y contrasena incorrecta, para no
  // filtrar que direcciones estan registradas.
  const valid = user && await bcrypt.compare(password, user.password_hash)
  if (!valid) {
    await audit.record(req, { action: 'auth.login.failed', targetType: 'user', details: { email } })
    throw ApiError.unauthorizedKey('errors.auth.invalidCredentials')
  }
  // `pending` antes que el generico: son dos situaciones distintas y la primera
  // tiene salida propia (reenviar el correo), la segunda no.
  if (user.status === 'pending') throw ApiError.emailNotVerifiedKey()
  if (user.status !== 'active') throw ApiError.accountSuspendedKey()

  const accessToken = tokens.signAccessToken(user)
  const refresh = await tokens.issueRefreshToken(user.id, {
    userAgent: req.get('user-agent'),
    sourceIp: req.ip
  })

  await db('users').where({ id: user.id }).update({ last_login_at: db.fn.now() })
  await audit.record(req, { action: 'auth.login', targetType: 'user', targetId: user.id })

  return ok(res, {
    access_token: accessToken,
    refresh_token: refresh.token,
    refresh_expires_at: refresh.expiresAt,
    user: await publicUser(user)
  })
}))

router.post('/refresh', validate(refreshSchema), asyncHandler(async (req, res) => {
  const row = await tokens.findValidRefreshToken(req.body.refresh_token)
  if (!row) throw ApiError.unauthorizedKey('errors.auth.refreshInvalid')

  const user = await loadUserForAuth({ 'users.id': row.user_id })
  if (!user) throw ApiError.unauthorizedKey('errors.auth.userGone')
  if (user.status === 'pending') throw ApiError.emailNotVerifiedKey()
  if (user.status !== 'active') throw ApiError.accountSuspendedKey()

  // Rotacion: el refresh usado se revoca y se emite uno nuevo.
  await tokens.revokeRefreshToken(req.body.refresh_token)
  const refresh = await tokens.issueRefreshToken(user.id, {
    userAgent: req.get('user-agent'),
    sourceIp: req.ip
  })

  return ok(res, {
    access_token: tokens.signAccessToken(user),
    refresh_token: refresh.token,
    refresh_expires_at: refresh.expiresAt,
    user: await publicUser(user)
  })
}))

router.post('/logout', validate(refreshSchema), asyncHandler(async (req, res) => {
  await tokens.revokeRefreshToken(req.body.refresh_token)
  return ok(res, { revoked: true })
}))

router.get('/me', authenticate, asyncHandler(async (req, res) => {
  // Por `publicUser` y no por un objeto inline: eran dos lugares que habia que
  // acordarse de tocar por cada campo nuevo del usuario, y el que se olvidara
  // producia un `undefined` silencioso en el panel.
  return ok(res, await publicUser(req.user))
}))

/**
 * Auto-edicion del perfil.
 *
 * Endpoint propio y NO una relajacion de `PATCH /users/:id`, por tres razones y
 * la tercera es la que decide:
 *
 * 1. El schema de aquel incluye `role` y `status`. Meterle un "si no tenes
 *    users.write solo podes tocar tu fila" dentro del handler que ademas revoca
 *    sesiones y reconcilia WireGuard y nftables pone una escalada de privilegios
 *    a un `if` de distancia. Aca `role` y `status` NO EXISTEN en el schema: la
 *    escalada es imposible por construccion, no por una comprobacion.
 * 2. `req.user.id` no necesita parsear ni comparar ningun `:id`.
 * 3. Aquel devuelve `shape()`, que **no trae `permissions`**. Sembrar eso en el
 *    store del panel deja al usuario sin permisos y esconde toda la UI de
 *    administracion -- el bug exacto que documenta `publicUser` y que no produce
 *    ningun error visible.
 *
 * El email y la contraseña quedan afuera a proposito: cambiar el email necesita
 * volver a verificarlo y la contraseña tiene su propio endpoint con
 * `current_password`.
 */
router.patch('/me', authenticate, validate(updateMeSchema), asyncHandler(async (req, res) => {
  await db('users').where({ id: req.user.id }).update({ ...req.body, updated_at: db.fn.now() })
  await audit.record(req, { action: 'auth.me.update', targetType: 'user', targetId: req.user.id, details: req.body })

  const user = await loadUserForAuth({ 'users.id': req.user.id })
  return ok(res, await publicUser(user))
}))

/**
 * Sube la foto de perfil. La imagen viene ya redimensionada por el navegador,
 * como data-URL dentro del JSON; el porque esta en `services/avatars.js`.
 */
router.put('/me/avatar', authenticate, validate(avatarSchema), asyncHandler(async (req, res) => {
  const { key, mime, bytes } = await avatars.guardar(req.user.id, req.body.data_url)
  await audit.record(req, { action: 'auth.me.avatar.update', targetType: 'user', targetId: req.user.id, details: { mime, bytes } })
  return ok(res, { avatar_key: key })
}))

router.delete('/me/avatar', authenticate, asyncHandler(async (req, res) => {
  await avatars.borrar(req.user.id)
  await audit.record(req, { action: 'auth.me.avatar.delete', targetType: 'user', targetId: req.user.id })
  return ok(res, { avatar_key: null })
}))

/**
 * Pedir un enlace para entrar. Es la puerta del ciber.
 *
 * Contesta SIEMPRE lo mismo, exista o no el correo: misma politica
 * anti-enumeracion que `POST /register`, y por el mismo motivo. Y el trabajo
 * pesado va despues de responder --- ver `enSegundoPlano` --- porque si no la
 * diferencia de TIEMPO delata lo que el mensaje callaba.
 */
router.post('/enlace', requireCaptcha('magic_link'), validate(z.object({
  email: z.string().email('errors.auth.invalidEmail').max(190),
  captcha_token: captchaToken
})), asyncHandler(async (req, res) => {
  const email = req.body.email

  // La respuesta va PRIMERO. Ver arriba.
  res.status(202).json({
    data: { enviado: true },
    message: 'Si esa dirección existe, te mandamos el enlace.'
  })

  enSegundoPlano('el envio del enlace magico', async () => {
    const token = await enlacesMagicos.pedir(email, { ip: req.ip })
    // En desarrollo el servicio devuelve el token para poder probar sin correo.
    // En produccion devuelve `null` -- ahi el enlace solo existe en la casilla.
    if (token) console.log(`[enlace] (dev) token para ${email}: ${token}`)
  })
}))

/**
 * Canjear el enlace: devuelve los tokens, igual que un login.
 *
 * Es `POST` y no `GET` a proposito. Un `GET` lo dispara cualquier cosa que
 * precargue la URL --- el antivirus del correo, el preview de un mensajero --- y
 * como el enlace es de UN SOLO USO, el usuario abriria un enlace ya gastado sin
 * haber hecho nada. La pantalla recibe el token de la URL y lo canjea con este
 * POST.
 */
router.post('/enlace/canjear', validate(z.object({
  token: z.string().min(16).max(200)
})), asyncHandler(async (req, res) => {
  const user = await enlacesMagicos.canjear(req.body.token)

  const accessToken = tokens.signAccessToken(user)
  const refresh = await tokens.issueRefreshToken(user.id, {
    userAgent: req.get('user-agent'),
    sourceIp: req.ip
  })

  await db('users').where({ id: user.id }).update({ last_login_at: db.fn.now() })
  await audit.record(req, { action: 'auth.login.magic', targetType: 'user', targetId: user.id })

  return ok(res, {
    access_token: accessToken,
    refresh_token: refresh.token,
    refresh_expires_at: refresh.expiresAt,
    user: await publicUser(user)
  })
}))

module.exports = router
