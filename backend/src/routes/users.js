'use strict'

const express = require('express')
const bcrypt = require('bcrypt')
const { z } = require('zod')

const db = require('../db/knex')
const tokens = require('../services/tokens')
const consoleTickets = require('../services/consoleTickets')
const networkEngine = require('../services/networkEngine')
const config = require('../config')
const mailer = require('../services/mailer')
const mailQueue = require('../services/mailQueue')
const audit = require('../middleware/audit')
const { authenticate, authorize, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()

/** Igual que en `routes/vms.js`: nunca lanza, y no consulta si no hay correo. */
async function avisarPorCorreo (userId, templateKey, armarVariables) {
  try {
    if (!mailer.isConfigured()) return
    const u = await db('users').where({ id: userId }).select('id', 'email', 'full_name', 'locale').first()
    if (!u) return
    await mailQueue.enqueue({
      userId: u.id,
      to: u.email,
      templateKey,
      locale: u.locale || 'es',
      variables: armarVariables(u)
    })
  } catch (err) {
    console.error(`[mail] no se pudo encolar ${templateKey}: ${err.message}`)
  }
}

router.use(authenticate)

const USER_COLUMNS = [
  'users.id', 'users.email', 'users.full_name', 'users.status', 'users.minutos',
  'users.last_login_at', 'users.created_at', 'users.updated_at', 'users.email_verified_at',
  // Para dibujar la foto en la grilla de administracion. `theme` y `locale` NO
  // van: son preferencias personales, no datos que un administrador necesite
  // ver ni tocar.
  'users.avatar_key',
  'users.role_id', 'roles.slug as role_slug', 'roles.name as role_name', 'roles.level as role_level'
]

function shape (row) {
  if (!row) return null
  const { role_id: roleId, role_slug: roleSlug, role_name: roleName, role_level: roleLevel, minutos, ...rest } = row
  return {
    ...rest,
    minutos: Math.floor(Number(minutos || 0)),
    // Los segundos exactos, ademas de los minutos enteros. La grilla muestra los
    // minutos; el dialogo de ajuste necesita el numero al ras, porque parte de
    // el para llenar las cuatro ruedas y volver a guardarlo sin perder el resto.
    segundos: Math.round(Number(minutos || 0) * 60),
    // MySQL devuelve 0/1 y el panel pinta un interruptor: sin esto, `0` llega
    // como numero y cualquier `!value` del lado del cliente funciona por
    // accidente hasta que alguien compare con `false`.
    role: { id: roleId, slug: roleSlug, name: roleName, level: roleLevel }
  }
}

const createSchema = z.object({
  email: z.string().email(),
  password: z.string().min(10, 'La contrasena debe tener al menos 10 caracteres'),
  full_name: z.string().min(1).max(128),
  role: z.enum(['user', 'admin', 'superadmin']).default('user'),
  status: z.enum(['active', 'suspended']).default('active'),
  minutos: z.coerce.number().min(0).max(100000).optional(),
})

const updateSchema = nonEmptyPatch(z.object({
  email: z.string().email().optional(),
  password: z.string().min(10).optional(),
  full_name: z.string().min(1).max(128).optional(),
  role: z.enum(['user', 'admin', 'superadmin']).optional(),
  status: z.enum(['active', 'suspended']).optional(),
  // El interruptor de "cuenta de prueba". Apagarlo es la via manual para darle
  // una IP publica dedicada a alguien que todavia no pago por la pasarela --
  // cobro por transferencia, un acuerdo, una demo-- y es a proposito una decision
  // con una persona atras. Lo automatico es al reves: un pago aprobado lo apaga
  // solo (`routes/payments.js`). Solo aplica a cuentas de rol `user`: ver
  // `assertTrialAplicaAlRol`.
  // El tiempo a favor NO se edita por aca a proposito: se carga comprando un
  // bloque, o lo ajusta un administrador con `POST /:id/minutos`, que ademas
  // deja el movimiento en la bitacora. Escribir la columna directo dejaria un
  // saldo sin explicacion.
}))

const listQuerySchema = z.object({
  status: z.enum(['active', 'suspended']).optional(),
  role: z.enum(['user', 'admin', 'superadmin']).optional(),
  q: z.string().max(190).optional()
}).merge(paginationSchema)

/**
 * Nadie puede crear ni promover a un rol de nivel mayor o igual al propio, con
 * la excepcion del superadmin. Evita que un Administrador se autopromueva o
 * fabrique otro Super Administrador.
 */
async function assertCanAssignRole (actor, roleSlug) {
  const role = await db('roles').where({ slug: roleSlug }).first()
  if (!role) throw ApiError.badRequest(`El rol "${roleSlug}" no existe`)

  if (actor.role_slug !== 'superadmin' && role.level >= actor.role_level) {
    throw ApiError.forbidden(`No podes asignar el rol "${roleSlug}", es de nivel igual o superior al tuyo`)
  }
  if (role.slug === 'admin' && !hasPermission(actor, 'roles.assign.admin') && actor.role_slug !== 'superadmin') {
    throw ApiError.forbidden('Solo un Super Administrador puede crear Administradores')
  }
  return role
}

/** Un actor solo puede modificar usuarios de nivel estrictamente menor (o a si mismo). */
function assertCanActOn (actor, target) {
  if (actor.id === target.id) return
  if (actor.role_slug === 'superadmin') return
  if (target.role_level >= actor.role_level) {
    throw ApiError.forbidden('No podes operar sobre un usuario de nivel igual o superior al tuyo')
  }
}

async function findUser (id) {
  const row = await db('users').join('roles', 'roles.id', 'users.role_id').where('users.id', id).select(USER_COLUMNS).first()
  if (!row) throw ApiError.notFound(`No existe el usuario ${id}`)
  return row
}

// --- Listado -----------------------------------------------------------------

router.get('/', authorize('users.read'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q)

  const filtered = () => {
    const query = db('users').join('roles', 'roles.id', 'users.role_id')
    if (q.status) query.where('users.status', q.status)
    if (q.role) query.where('roles.slug', q.role)
    if (q.q) query.where(b => b.where('users.email', 'like', `%${q.q}%`).orWhere('users.full_name', 'like', `%${q.q}%`))
    return query
  }

  const [{ total }] = await filtered().count({ total: 'users.id' })
  const rows = await filtered().select(USER_COLUMNS).orderBy('users.id').limit(page.limit).offset(page.offset)

  return ok(res, rows.map(shape), pageMeta(page, Number(total)))
}))

// --- Alta --------------------------------------------------------------------

router.post('/', authorize('users.write'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body
  const role = await assertCanAssignRole(req.user, body.role)

  if (await db('users').where({ email: body.email }).first()) {
    throw ApiError.conflict(`Ya existe un usuario con el email ${body.email}`)
  }

  const userId = await db.transaction(async (trx) => {
    const [id] = await trx('users').insert({
      email: body.email,
      password_hash: await bcrypt.hash(body.password, 12),
      full_name: body.full_name,
      role_id: role.id,
      status: body.status,
    })

    // Minutos de regalo al crear la cuenta. Reemplaza al saldo inicial en
    // creditos: en el ciber lo que se le da a alguien es TIEMPO.
    if (body.minutos) {
      await trx('users').where({ id }).update({ minutos: Number(body.minutos) })
    }

    return id
  })

  await audit.record(req, { action: 'user.create', targetType: 'user', targetId: userId, details: { email: body.email, role: body.role } })
  return created(res, shape(await findUser(userId)))
}))

// --- Detalle -----------------------------------------------------------------

router.get('/:id', asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  // Cualquiera puede ver su propio perfil; para el resto hace falta users.read.
  if (id !== req.user.id && !hasPermission(req.user, 'users.read')) throw ApiError.forbidden()
  return ok(res, shape(await findUser(id)))
}))

// --- Modificacion ------------------------------------------------------------

router.patch('/:id', authorize('users.write'), validate(updateSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const target = await findUser(id)
  assertCanActOn(req.user, target)

  const patch = {}
  if (req.body.email !== undefined) {
    const dup = await db('users').where({ email: req.body.email }).whereNot({ id }).first()
    if (dup) throw ApiError.conflict(`Ya existe un usuario con el email ${req.body.email}`)
    patch.email = req.body.email
  }
  if (req.body.full_name !== undefined) patch.full_name = req.body.full_name
  if (req.body.status !== undefined) patch.status = req.body.status
  if (req.body.password !== undefined) patch.password_hash = await bcrypt.hash(req.body.password, 12)
  if (req.body.role !== undefined) {
    const role = await assertCanAssignRole(req.user, req.body.role)
    patch.role_id = role.id
  }
  // No revoca sesiones ni toca nada mas: cambia lo que la cuenta PUEDE PEDIR de
  // ahora en adelante, no lo que ya tiene. Volver a marcar trial a alguien no le
  // saca la IP que ya esta usando -- para eso hay que editar la VM--, igual que
  // subirle el precio a un plan no reescribe lo que paga una VM que ya andaba.
  //

  patch.updated_at = db.fn.now()
  await db('users').where({ id }).update(patch)

  // Cambiar contrasena, suspender o cambiar de rol invalida las sesiones activas.
  // Los tickets de consola van aparte: viven en memoria, no en `refresh_tokens`,
  // y sin revocarlos quedaba una ventana de 30 s en la que una cuenta recien
  // suspendida todavia podia abrir la pantalla de una VM.
  if (patch.password_hash || patch.role_id || patch.status === 'suspended') {
    await tokens.revokeAllForUser(id)
    consoleTickets.revokeForUser(id)
  }

  // Suspender una cuenta tiene que cortarle el acceso a sus VMs, y las reglas
  // del firewall filtran por `users.status = 'active'`: reconciliar alcanza para
  // cortar, y para restituir al reactivar.
  if (patch.status !== undefined) {
    // Que falle el corte no debe hacer fracasar la suspension: la cuenta ya
    // quedo suspendida en la base y el reconcile periodico reintenta. Se
    // registra para que no pase inadvertido.
    await networkEngine.syncAllRules().catch(err => console.error(`[network] no se pudo reconciliar el firewall al cambiar el estado del usuario ${id}: ${err.message}`))
  }

  await audit.record(req, { action: 'user.update', targetType: 'user', targetId: id, details: req.body })

  // El estado PREVIO sale de `target`, que ya estaba cargado desde antes del
  // UPDATE: sin el no habria forma de distinguir "se suspendio ahora" de "ya
  // estaba suspendida y se le cambio el nombre", y el usuario recibiria el mismo
  // aviso cada vez que un admin le toca cualquier campo.
  if (patch.status !== undefined && patch.status !== target.status) {
    if (patch.status === 'suspended') {
      await avisarPorCorreo(id, 'account.suspended', (u) => ({
        full_name: u.full_name,
        reason: req.body.reason || '—'
      }))
    } else if (patch.status === 'active' && target.status === 'suspended') {
      await avisarPorCorreo(id, 'account.reactivated', (u) => ({
        full_name: u.full_name,
        login_url: `${config.mail.panelPublicUrl || ''}/login`
      }))
    }
  }

  return ok(res, shape(await findUser(id)))
}))

// --- Baja --------------------------------------------------------------------

router.delete('/:id', authorize('users.delete'), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  if (id === req.user.id) throw ApiError.badRequest('No podes eliminar tu propio usuario')

  const target = await findUser(id)
  assertCanActOn(req.user, target)

  const vms = await db('vms').where({ owner_user_id: id }).count({ total: 'id' }).first()
  if (Number(vms.total) > 0) {
    throw ApiError.conflict(`El usuario tiene ${vms.total} VM(s) asignadas: transferilas o eliminalas primero`)
  }

  await db('users').where({ id }).del()
  await audit.record(req, { action: 'user.delete', targetType: 'user', targetId: id, details: { email: target.email } })

  // Se encola DESPUES del borrado y con los datos que ya estan en memoria: la
  // fila ya no existe, asi que `avisarPorCorreo` no serviria -- va derecho a la
  // cola, con `userId: null` porque la FK es SET NULL.
  try {
    if (mailer.isConfigured()) {
      await mailQueue.enqueue({
        userId: null,
        to: target.email,
        templateKey: 'account.deleted',
        locale: 'es',
        variables: { full_name: target.full_name }
      })
    }
  } catch (err) {
    console.error(`[mail] no se pudo encolar account.deleted: ${err.message}`)
  }

  return noContent(res)
}))

// --- Uso y facturacion -------------------------------------------------------

/**
 * Se mantiene la ruta `/usage` aunque las cuotas ya no existan: es la que el
 * panel viene consultando y ahora devuelve el resumen de creditos (saldo,
 * consumo por hora, autonomia). Acreditar y ver los movimientos vive en
 * `/api/billing`.
 */
router.get('/:id/usage', asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  if (id !== req.user.id && !hasPermission(req.user, 'users.read')) throw ApiError.forbidden()
  const u = await findUser(id)
  // Lo que antes era saldo, consumo por hora y autonomia. En el ciber es una
  // sola cosa: cuanto tiempo le queda.
  const sesiones = await db('sesiones').where({ user_id: id }).count({ n: 'id' }).first()
  return ok(res, {
    minutos: Math.floor(Number(u.minutos || 0)),
    sesiones_totales: Number(sesiones.n)
  })
}))

/**
 * Ajusta los minutos de una cuenta. Exclusivo de administracion.
 *
 * Reemplaza al movimiento de saldo del panel de hosting. Va AUDITADO y con
 * motivo obligatorio por el mismo motivo que aquel: regalar tiempo es una
 * operacion con consecuencia economica, y en dos meses "¿por que esta cuenta
 * tenia tres horas?" tiene que tener respuesta.
 *
 * Acepta negativos --- quitar tiempo tambien es una operacion legitima: una
 * carga por error, un reembolso al reves --- pero no deja el saldo bajo cero:
 * una deuda en minutos no significa nada, no hay forma de cobrarla y lo unico
 * que haria es impedirle a alguien empezar una sesion sin decirle por que.
 */
/**
 * Ajusta el tiempo a favor de una cuenta.
 *
 * ------------------------------------------------------------------------
 * POR QUE EN SEGUNDOS
 * ------------------------------------------------------------------------
 *
 * La columna guarda MINUTOS, pero esta ruta habla en SEGUNDOS. No es un
 * capricho: la pantalla ofrece cuatro ruedas --- dias, horas, minutos y
 * segundos --- y el segundo es la unidad chica de todas. Si la ruta pidiera
 * minutos, la pantalla tendria que dividir por 60 antes de mandar, y esa
 * division es exactamente donde se pierde el segundo suelto que alguien puso a
 * proposito.
 *
 * La vuelta se redondea, no se trunca. `minutos` es un DECIMAL de escala 4, asi
 * que un segundo se guarda como 0,0167 y al leerlo da 1,002 segundos: con
 * `floor` un ajuste de un segundo volveria como cero y la pantalla mostraria
 * algo distinto de lo que se acaba de guardar.
 *
 * ------------------------------------------------------------------------
 * SUMAR Y PONER SON DOS COSAS
 * ------------------------------------------------------------------------
 *
 * `segundos` suma o resta (con signo); `segundos_totales` fija el saldo exacto.
 * Van separados y es obligatorio elegir uno: un solo campo ambiguo es como se
 * termina poniendo en 30 minutos a alguien que tenia 5 horas.
 *
 * Las dos quedan en la bitacora con el antes, el despues y el motivo, porque
 * regalar tiempo tiene consecuencia economica y sin el "antes" un ajuste no se
 * puede revisar despues.
 */
const MIN_POR_SEG = 1 / 60

router.post('/:id/minutos', authorize('billing.manage'), validate(z.object({
  segundos: z.coerce.number().int().refine((n) => n !== 0, 'Poné una cantidad distinta de cero').optional(),
  segundos_totales: z.coerce.number().int().min(0).max(400 * 24 * 3600).optional(),
  description: z.string().max(255).optional()
}).refine(
  (b) => (b.segundos === undefined) !== (b.segundos_totales === undefined),
  { message: 'Mandá `segundos` (sumar o restar) o `segundos_totales` (poner el saldo exacto), no las dos ni ninguna' }
)), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const usuario = await findUser(id)

  const movimiento = await db.transaction(async (trx) => {
    // `forUpdate` porque entre leer y escribir puede acreditar un pago: sin el
    // bloqueo, el ajuste se calcularia sobre un saldo viejo y se comeria la
    // compra.
    const u = await trx('users').where({ id }).forUpdate().first()
    const antes = Math.round(Number(u.minutos || 0) * 60)
    const despues = req.body.segundos_totales !== undefined
      ? req.body.segundos_totales
      // El piso en cero es del negocio, no de la base: un saldo negativo seria
      // una deuda, y en el ciber no puede haber deuda --- no se empieza a usar
      // sin tiempo comprado.
      : Math.max(0, antes + req.body.segundos)
    await trx('users').where({ id }).update({ minutos: despues * MIN_POR_SEG, updated_at: trx.fn.now() })
    return { antes, despues }
  })

  await audit.record(req, {
    action: 'user.minutos.ajuste',
    targetType: 'user',
    targetId: id,
    details: {
      email: usuario.email,
      segundos_antes: movimiento.antes,
      segundos_despues: movimiento.despues,
      delta: movimiento.despues - movimiento.antes,
      modo: req.body.segundos_totales !== undefined ? 'exacto' : 'ajuste',
      motivo: req.body.description || null
    }
  })

  return ok(res, {
    segundos: movimiento.despues,
    minutos: Math.floor(movimiento.despues / 60)
  })
}))

module.exports = router
