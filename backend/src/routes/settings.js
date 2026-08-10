'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const audit = require('../middleware/audit')
const mailer = require('../services/mailer')
const mailTemplates = require('../services/mailTemplates')
const captcha = require('../services/captcha')
const { PLANTILLAS, LOCALES } = require('../config/emailTemplates')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Ajustes de presentacion del panel, correo saliente y plantillas.
 *
 * La LECTURA de `/public` es publica y sin autenticar, y eso es deliberado: la
 * pantalla de login muestra el nombre y el isotipo del panel, la de cuenta
 * suspendida el correo de contacto, y el formulario de registro necesita saber si
 * el alta esta abierta -- los tres hacen falta ANTES de tener token, o justamente
 * cuando ya no se va a tener ninguno. Lo unico que expone es como se llama el
 * producto, con que imagen se presenta, a donde escribir y si se puede crear una
 * cuenta: nada que proteger.
 *
 * TODO LO DEMAS es exclusivo de superadmin. Y hay una linea que no se cruza:
 * **ni la configuracion de SMTP ni las plantillas asoman por `/public`**. La
 * primera tiene un usuario y un servidor; las segundas son texto interno que no
 * le sirve a nadie sin sesion.
 *
 * La escritura de los ajustes es de superadmin porque el nombre es la identidad
 * del producto y la lista de dominios es una decision de negocio, no una
 * preferencia de operacion.
 */

const router = express.Router()

/**
 * Valida la direccion del isotipo.
 *
 * Lista BLANCA de esquemas, y no una lista negra de `javascript:`. Esto no es
 * paranoia de manual: el valor termina crudo en el `src` de una imagen que se
 * pinta en el LOGIN, o sea sin sesion y para todo el que entre. Una lista negra
 * la esquiva cualquier variante que el navegador normaliza y un regex no
 * --`JaVaScRiPt:`, un tabulador en el medio, un caracter de control adelante--,
 * y perder esa carrera se paga con XSS almacenado. `new URL()` implementa la
 * misma normalizacion que el navegador, asi que comparar `protocol` contra dos
 * valores es la unica forma de no correrla.
 *
 * `//host/x` se rechaza aparte: empieza con `/`, asi que pasaria por "ruta del
 * propio sitio", pero es protocolo-relativa y apunta a OTRO dominio. Quien
 * quiera un CDN escribe `https://` y se ve lo que esta haciendo.
 */
function esUrlDeImagen (valor) {
  const v = String(valor == null ? '' : valor).trim()
  if (!v) return false
  if (v.startsWith('//')) return false
  // Ruta del propio sitio. Se rechaza la barra invertida porque Windows y
  // algunos navegadores la normalizan a `/`, y `/\evil.tld` termina siendo
  // protocolo-relativa por la puerta de atras.
  if (v.startsWith('/')) return !v.includes('\\')
  try {
    const u = new URL(v)
    return u.protocol === 'http:' || u.protocol === 'https:'
  } catch {
    return false
  }
}

const settingsSchema = z.object({
  panel_name: z.string().min(1).max(64),
  // Vacio se guarda como NULL, igual que `support_email`: es lo que le permite a
  // la barra decidir entre mostrar el isotipo o no mostrar nada.
  logo_url: z.union([
    z.literal('').transform(() => null),
    z.null(),
    z.string().trim().max(512).refine(esUrlDeImagen, 'Tiene que ser una ruta que empiece con "/" o una URL http/https')
  ]).optional(),
  // El campo vacio se guarda como NULL, no como cadena vacia: es lo que le
  // permite a la pantalla de suspension decidir entre mostrar un enlace de
  // correo o el texto generico, sin tener que adivinar.
  support_email: z.union([
    z.literal('').transform(() => null),
    z.null(),
    z.string().email('Correo invalido').max(190)
  ]).optional(),
  registration_enabled: z.boolean().optional(),
  allowed_email_domains: z.union([
    z.literal('').transform(() => null),
    z.null(),
    z.string().max(4000)
  ]).optional(),
  // Cuantas VMs puede tener a la vez una cuenta de prueba; `0` es sin tope. El
  // techo de 100 no pretende ser una politica: es el mismo tipo de red de
  // seguridad que `MAX_SOBRESUSCRIPCION_CPU`, para que un cero de mas tipeado en
  // el formulario no se convierta en un tope que no limita nada.
  trial_max_vms: z.coerce.number().int().min(0).max(100).optional(),
  // Cuantas horas sobrevive una VM de prueba despues de que la suspenden por
  // falta de saldo; `0` = no se borra nunca. El techo de 8760 --un año-- es la
  // misma red de seguridad de siempre: un plazo mas largo que eso no es una
  // politica, es un cero de mas.
  trial_delete_after_hours: z.coerce.number().int().min(0).max(8760).optional()
})

/**
 * Normaliza la lista de dominios: minusculas, sin espacios, sin duplicados y sin
 * la arroba que la gente pega por costumbre (`@gmail.com`).
 *
 * Vacio se guarda como NULL, que significa **cualquier dominio**. No "ninguno":
 * si borrar el campo matara el registro, el sintoma seria un alta rota sin un
 * solo mensaje que explique por que, y nadie relacionaria las dos cosas.
 */
function normalizarDominios (texto) {
  if (!texto) return null
  const lista = [...new Set(
    String(texto)
      .split(/[\s,;]+/)
      .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
      .filter(Boolean)
  )]
  return lista.length ? lista.join(',') : null
}

async function current () {
  const row = await db('app_settings').where({ id: 1 }).first()
  // Sin fila (base a medio migrar) se devuelven los valores por defecto en vez
  // de reventar: que el panel no tenga nombre no puede impedir que se entre.
  return {
    panel_name: row ? row.panel_name : 'LuchoVMs',
    // El `||` colapsa la cadena vacia a NULL tambien: una fila escrita a mano por
    // SQL puede tener `''`, y para la barra eso significa lo mismo que no tener.
    logo_url: (row && row.logo_url) || null,
    support_email: (row && row.support_email) || null,
    registration_enabled: Boolean(row && row.registration_enabled),
    allowed_email_domains: (row && row.allowed_email_domains) || null,
    // El `??` y no `||`: con `||`, un tope guardado en 0 --que significa SIN
    // TOPE-- se leeria como ausente y volveria como 1. Es justo el valor que hay
    // que poder guardar.
    trial_max_vms: Number(row?.trial_max_vms ?? 1),
    // Mismo `??` que arriba y por lo mismo: el 0 es un valor con significado
    // propio -- "no borrar nunca"-- y con `||` volveria como 24.
    trial_delete_after_hours: Number(row?.trial_delete_after_hours ?? 24)
  }
}

router.get('/public', asyncHandler(async (_req, res) => {
  const s = await current()
  return ok(res, {
    panel_name: s.panel_name,
    // Tan publico como el nombre: es la cara del producto y se pinta en el
    // login, o sea antes de que exista un token. Ademas el archivo al que apunta
    // lo sirve nginx sin autenticar de todas formas.
    logo_url: s.logo_url,
    support_email: s.support_email,
    // El registro se ofrece SOLO si ademas hay SMTP: sin correo el alta no
    // puede completarse nunca, y mostrar un boton que lleva a un formulario
    // condenado es peor que no mostrarlo. Los dominios aceptados se publican
    // para que el formulario pueda avisar antes de mandar; no son un secreto.
    registration_enabled: s.registration_enabled && mailer.isConfigured(),
    allowed_email_domains: s.allowed_email_domains,
    // La clave del sitio es publica por diseño: viaja en el HTML de cualquier
    // pagina con reCAPTCHA. Sin captcha configurado va `provider: null` y el
    // frontend directamente no carga el script de Google -- el mismo criterio
    // que `registration_enabled` con el SMTP.
    captcha: {
      provider: captcha.isConfigured() ? 'recaptcha' : null,
      site_key: captcha.isConfigured() ? captcha.describe().site_key : null
    }
  })
}))

router.get('/', authenticate, authorize('settings.manage'), asyncHandler(async (_req, res) => ok(res, await current())))

router.put('/', authenticate, authorize('settings.manage'), validate(settingsSchema), asyncHandler(async (req, res) => {
  const patch = { ...req.body }
  if ('allowed_email_domains' in patch) patch.allowed_email_domains = normalizarDominios(patch.allowed_email_domains)

  await db('app_settings').where({ id: 1 }).update({ ...patch, updated_at: db.fn.now() })
  await audit.record(req, { action: 'settings.update', targetType: 'settings', details: patch })
  return ok(res, await current())
}))

// --- Correo saliente --------------------------------------------------------

/**
 * Diagnostico del SMTP. Nunca devuelve la contraseña.
 *
 * Sin esto, "no anda" no distingue entre tres cosas que se arreglan en lugares
 * distintos: que falte una variable, que el proceso no haya releido el `.env`
 * despues de editarlo, o que el servidor este rechazando las credenciales.
 */
router.get('/smtp', authenticate, authorize('settings.manage'), asyncHandler(async (_req, res) => {
  return ok(res, mailer.describe())
}))

/**
 * Lo mismo para el captcha, y por el mismo motivo: sin esto, "el registro sigue
 * llenandose de bots" no distingue entre que falten las claves, que el proceso
 * no haya releido el `.env`, o que el umbral este tan bajo que no rechaza nada.
 * La clave secreta no sale nunca.
 */
router.get('/captcha', authenticate, authorize('settings.manage'), asyncHandler(async (_req, res) => {
  return ok(res, captcha.describe())
}))

const smtpTestSchema = z.object({
  template_key: z.string().max(64).optional(),
  locale: z.enum(LOCALES).optional()
}).partial()

/**
 * Manda un correo de prueba. Es el UNICO envio sincrono del panel, y esta bien
 * que lo sea: el operador necesita el error real del servidor, no un "quedó
 * encolado" que lo obligue a ir a mirar otra pantalla.
 *
 * El destinatario es `req.user.email` y SOLO eso. Aceptar un `to` en el cuerpo
 * convertiria el panel en un relay de spam autenticado: con una sola cuenta de
 * superadmin comprometida se podria mandar correo a cualquier direccion desde un
 * dominio con reputacion.
 *
 * El techo de tiempo es ~30 s (verify 10 + send 20), muy por debajo del corte de
 * 100 s de Cloudflare.
 */
router.post('/smtp/test', authenticate, authorize('settings.manage'), validate(smtpTestSchema), asyncHandler(async (req, res) => {
  mailer.assertConfigured()

  const templateKey = req.body.template_key || 'smtp.test'
  const locale = req.body.locale || 'es'

  try {
    await mailer.verifyConnection()
  } catch (err) {
    throw ApiError.badRequest(
      `El servidor SMTP rechazó la conexión: ${primeraLinea(err.message)}`,
      detallesDeError(err)
    )
  }

  const { subject, html, text } = await mailTemplates.render(templateKey, locale, {
    full_name: req.user.full_name,
    host: mailer.describe().host,
    port: String(mailer.describe().port),
    // Valores de muestra para poder probar CUALQUIER plantilla desde acá y ver
    // como queda de verdad en un buzon, que es lo unico que dice si el diseño
    // sobrevive al cliente de correo.
    ...muestra(req.user)
  })

  let info
  try {
    info = await mailer.sendNow({ to: req.user.email, subject, html, text })
  } catch (err) {
    await audit.record(req, { action: 'settings.smtp.test', targetType: 'settings', details: { to: req.user.email, ok: false } })
    throw ApiError.badRequest(
      `No se pudo enviar: ${primeraLinea(err.message)}`,
      detallesDeError(err)
    )
  }

  await audit.record(req, { action: 'settings.smtp.test', targetType: 'settings', details: { to: req.user.email, ok: true, template: templateKey } })
  return ok(res, {
    to: req.user.email,
    template_key: templateKey,
    message_id: info.messageId,
    accepted: info.accepted,
    rejected: info.rejected,
    response: primeraLinea(info.response)
  })
}))

/**
 * Algunos servidores devuelven el envelope entero en el error. Una linea alcanza
 * para diagnosticar y no desborda el cartel del panel.
 */
function primeraLinea (texto) {
  return String(texto || '').split('\n')[0].slice(0, 300)
}

function detallesDeError (err) {
  return [{
    field: 'smtp',
    message: [err.code, err.responseCode, primeraLinea(err.response)].filter(Boolean).join(' · ') || 'sin detalle'
  }]
}

/** Datos de muestra para previsualizar cualquier plantilla. */
function muestra (user) {
  return {
    full_name: user.full_name,
    verify_url: 'https://ejemplo/verify?token=MUESTRA',
    reset_url: 'https://ejemplo/reset?token=MUESTRA',
    login_url: 'https://ejemplo/login',
    forgot_url: 'https://ejemplo/forgot',
    support_url: 'https://ejemplo/soporte',
    billing_url: 'https://ejemplo/perfil',
    vm_url: 'https://ejemplo/vms/1',
    ticket_url: 'https://ejemplo/soporte/1',
    expires_hours: '24',
    expires_minutes: '60',
    vm_name: 'web-produccion',
    vm_ip: '10.0.0.25',
    vm_user: 'root',
    vm_port: '31022',
    resources: 'web-produccion, base-datos y la red VPN "oficina"',
    balance: '-2.5000',
    currency: 'créditos',
    reason: 'motivo de ejemplo',
    ticket_id: '42',
    ticket_subject: 'No puedo conectarme por SSH',
    ticket_excerpt: 'Desde ayer me da tiempo de espera agotado al conectar…',
    user_email: user.email,
    author: 'Soporte',
    priority: 'normal',
    category: 'general'
  }
}

// --- Plantillas de correo ---------------------------------------------------

const templateSchema = z.object({
  subject: z.string().trim().min(1).max(255),
  body_html: z.string().min(1).max(200_000)
})

function shapeTemplate (row, def) {
  return {
    template_key: row.template_key,
    locale: row.locale,
    subject: row.subject,
    body_html: row.body_html,
    updated_at: row.updated_at,
    descripcion: def ? def.descripcion : null,
    variables: def ? mailTemplates.variablesPermitidas(row.template_key) : [],
    // Para que el panel pueda marcar cuales fueron tocadas y ofrecer restaurar
    // solo esas. Se compara contra el catalogo del codigo, que es la referencia.
    personalizada: def ? esDistintaDelDefault(row, def) : false
  }
}

function esDistintaDelDefault (row, def) {
  const base = def.defaults[row.locale]
  if (!base) return true
  return base.subject !== row.subject || base.body_html !== row.body_html
}

router.get('/email-templates', authenticate, authorize('settings.manage'), asyncHandler(async (_req, res) => {
  const filas = await db('email_templates').orderBy(['template_key', 'locale'])
  return ok(res, filas.map((f) => shapeTemplate(f, PLANTILLAS[f.template_key])))
}))

router.put('/email-templates/:key/:locale', authenticate, authorize('settings.manage'), validate(templateSchema), asyncHandler(async (req, res) => {
  const { key, locale } = req.params
  if (!PLANTILLAS[key]) throw ApiError.notFound(`No existe la plantilla "${key}"`)
  if (!LOCALES.includes(locale)) throw ApiError.badRequest(`Idioma "${locale}" no soportado`)

  // Valida las variables contra la lista blanca ANTES de guardar: es el unico
  // momento en que hay una persona mirando que pueda corregir el error. Al
  // renderizar, en cambio, una variable desconocida sale vacia y no lanza --
  // fallar a mitad de un envio en un worker de fondo no lo ve nadie.
  const { avisos } = mailTemplates.validarParaGuardar(key, req.body)
  const bodyHtml = mailTemplates.sanearHtml(req.body.body_html)

  const existe = await db('email_templates').where({ template_key: key, locale }).first()
  if (existe) {
    await db('email_templates').where({ id: existe.id }).update({
      subject: req.body.subject, body_html: bodyHtml,
      updated_by_user_id: req.user.id, updated_at: db.fn.now()
    })
  } else {
    await db('email_templates').insert({
      template_key: key, locale, subject: req.body.subject, body_html: bodyHtml,
      updated_by_user_id: req.user.id
    })
  }

  await audit.record(req, { action: 'settings.template.update', targetType: 'email_template', targetId: `${key}/${locale}`, details: { subject: req.body.subject } })
  const fila = await db('email_templates').where({ template_key: key, locale }).first()
  return ok(res, { ...shapeTemplate(fila, PLANTILLAS[key]), avisos })
}))

/** Vuelve al texto del catalogo del codigo. Es el "deshacer" del editor. */
router.post('/email-templates/:key/:locale/reset', authenticate, authorize('settings.manage'), asyncHandler(async (req, res) => {
  const { key, locale } = req.params
  const def = PLANTILLAS[key]
  if (!def) throw ApiError.notFound(`No existe la plantilla "${key}"`)
  const base = def.defaults[locale]
  if (!base) throw ApiError.badRequest(`La plantilla "${key}" no tiene texto por defecto en "${locale}"`)

  await db('email_templates').where({ template_key: key, locale }).del()
  await db('email_templates').insert({
    template_key: key, locale, subject: base.subject, body_html: base.body_html,
    updated_by_user_id: req.user.id
  })

  await audit.record(req, { action: 'settings.template.reset', targetType: 'email_template', targetId: `${key}/${locale}` })
  const fila = await db('email_templates').where({ template_key: key, locale }).first()
  return ok(res, shapeTemplate(fila, def))
}))

const previewSchema = z.object({
  template_key: z.string().max(64),
  locale: z.enum(LOCALES),
  subject: z.string().max(255),
  body_html: z.string().max(200_000)
})

/**
 * Previsualiza el BORRADOR que esta en el editor, sin tocar la base ni enviar
 * nada. Devuelve el HTML ya envuelto y con datos de muestra.
 *
 * El panel lo muestra en un `<iframe sandbox>` SIN `allow-scripts`, nunca con
 * `dangerouslySetInnerHTML`: eso pondria el cuerpo de la plantilla en el mismo
 * origen que la sesion del superadmin, y el saneado por regex del guardado no es
 * una defensa suficiente para eso.
 */
router.post('/email-templates/preview', authenticate, authorize('settings.manage'), validate(previewSchema), asyncHandler(async (req, res) => {
  const { template_key: key, locale } = req.body
  if (!PLANTILLAS[key]) throw ApiError.notFound(`No existe la plantilla "${key}"`)

  const valores = muestra(req.user)
  const settings = await db('app_settings').where({ id: 1 }).first()
  const globales = {
    panel_name: settings?.panel_name || 'LuchoVMs',
    support_email: settings?.support_email || 'soporte@ejemplo.com',
    panel_url: 'https://ejemplo',
    year: String(new Date().getFullYear())
  }
  const todos = { ...globales, ...valores }

  const subject = mailTemplates.sustituir(req.body.subject, todos, 'subject', `${key} (borrador)`)
  const contenido = mailTemplates.sustituir(mailTemplates.sanearHtml(req.body.body_html), todos, 'html', `${key} (borrador)`)

  // El envoltorio sale de la base (o del catalogo), porque lo que se quiere ver
  // es como queda ESTE cuerpo adentro del marco real.
  const layout = await mailTemplates.cargar('layout.base', locale)
  const html = mailTemplates.sustituir(layout.body_html, { ...globales, content: ' CONTENT ' }, 'html', 'layout.base')
    .replace(' CONTENT ', contenido)

  return ok(res, { subject, html, text: mailTemplates.htmlToText(html) })
}))

module.exports = router
// Se exporta aparte del router para poder probarlo sin levantar Express ni la
// base: es una funcion pura y es la que decide si una cadena entra o no al `src`
// de una imagen que ve todo el mundo.
module.exports.esUrlDeImagen = esUrlDeImagen
