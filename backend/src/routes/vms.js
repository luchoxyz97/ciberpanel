'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const hostInventory = require('../services/hostInventory')
const libvirtDomain = require('../services/libvirtDomain')
const vmProvisioning = require('../services/vmProvisioning')
const networkEngine = require('../services/networkEngine')
const consoleTickets = require('../services/consoleTickets')
const guestAgent = require('../services/guestAgent')
const windowsNetwork = require('../services/windowsNetwork')
const guestNetwork = require('../services/guestNetwork')
const osDetect = require('../services/osDetect')
const provisioningStatus = require('../services/provisioningStatus')
const vmUsage = require('../services/vmUsage')
const billing = require('../services/billing')
const cloudInit = require('../services/cloudInit')
const vpnEligibility = require('../services/vpnEligibility')
const wgEngine = require('../services/wgEngine')
const mailer = require('../services/mailer')
const mailQueue = require('../services/mailQueue')
const audit = require('../middleware/audit')
const { authenticate, authorize, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()

/**
 * Encola un aviso para el dueño de una VM.
 *
 * `variables` se arma con una funcion y no con un objeto para no ir a buscar el
 * usuario cuando no hace falta -- si no hay correo configurado, `enqueue` corta
 * antes y esta consulta no ocurre.
 *
 * NUNCA lanza: el mismo contrato que `audit.record`. Que falle un correo no
 * puede hacer fracasar el alta ni la baja de una maquina.
 */
async function avisarPorCorreo (userId, templateKey, armarVariables) {
  try {
    if (!mailer.isConfigured()) return
    const dueño = await db('users').where({ id: userId }).select('id', 'email', 'full_name', 'locale').first()
    if (!dueño) return
    await mailQueue.enqueue({
      userId: dueño.id,
      to: dueño.email,
      templateKey,
      locale: dueño.locale || 'es',
      variables: armarVariables(dueño)
    })
  } catch (err) {
    console.error(`[mail] no se pudo encolar ${templateKey}: ${err.message}`)
  }
}

router.use(authenticate)

const listQuerySchema = z.object({
  owner_id: z.coerce.number().int().min(1).optional(),
  managed: z.enum(['true', 'false']).optional()
}).merge(paginationSchema)

const nameSchema = z.string().regex(/^[a-z0-9-]{3,64}$/, 'Solo minusculas, digitos y guiones, 3-64 caracteres')

// O un plan del catalogo, o los tres recursos a mano. Con plan, los recursos
// salen de el y lo que se manda aparte se ignora: dos fuentes para el mismo
// dato es como se termina cobrando un tamano y entregando otro.
const createSchema = z.object({
  name: nameSchema,
  template_id: z.number().int(),
  plan_id: z.number().int().min(1).optional(),
  vcpus: z.number().int().min(1).max(64).optional(),
  memory_mb: z.number().int().min(256).optional(),
  disk_gb: z.number().int().min(1).optional(),
  owner_user_id: z.number().int().min(1).optional(),
  ssh_public_key: z.string().min(1).max(4096).optional(),
  ip_pool_id: z.number().int().min(1).optional(),
  // Como pide su red un usuario comun: un booleano, no un id de bridge. Ausente
  // o `false` = IP privada con NAT compartida, que es el default.
  //
  // Es deliberado que NO sea `network_bridge_id`: un usuario comun no puede leer
  // `/network/bridges` -- es `network.bridges.read`, un permiso de
  // infraestructura -- asi que pedirle un id era pedirle un dato que no tiene
  // forma de conocer. Ademas el id es topologia: mañana puede haber tres bridges
  // NAT y la decision del usuario sigue siendo la misma, "con IP publica o sin
  // ella".
  public_ip: z.boolean().optional(),
  network_bridge_id: z.number().int().min(1).optional(),
  // VM sin cargo, para infraestructura propia. Requiere `plans.manage`.
  billing_exempt: z.boolean().optional()
}).refine(
  (v) => v.plan_id || (v.vcpus && v.memory_mb && v.disk_gb),
  { message: 'Indicá un plan (plan_id) o los tres recursos (vcpus, memory_mb, disk_gb)' }
).refine(
  (v) => !(v.public_ip !== undefined && v.network_bridge_id !== undefined),
  {
    message: 'Indicá "public_ip" o "network_bridge_id", no los dos: son dos formas de decidir lo mismo y no hay una regla razonable para desempatarlas',
    path: ['public_ip']
  }
)

// Edicion de una VM ya creada. Reemplaza al viejo `resizeSchema`, que solo
// aceptaba los tres recursos: ahora tambien se cambia de plan, se pone o se
// saca la IP publica y se renombra. Todo con la VM apagada -- ver
// `vmProvisioning.editVm`.
const editSchema = nonEmptyPatch(z.object({
  plan_id: z.number().int().min(1).optional(),
  vcpus: z.number().int().min(1).max(64).optional(),
  memory_mb: z.number().int().min(256).optional(),
  disk_gb: z.number().int().min(1).optional(),
  public_ip: z.boolean().optional(),
  name: nameSchema.optional()
}))

  .refine(
    // Un plan trae sus propios recursos; mandar ademas los sueltos deja dos
    // fuentes para el mismo dato, que es como se termina cobrando un tamaño y
    // entregando otro.
    (v) => !(v.plan_id && (v.vcpus !== undefined || v.memory_mb !== undefined || v.disk_gb !== undefined)),
    { message: 'Elegí un plan o poné los recursos a mano, no las dos cosas', path: ['plan_id'] }
  )

const transferSchema = z.object({ to_user_id: z.number().int().min(1) })
const suspendSchema = z.object({ reason: z.string().max(255).optional() })
const reassignIpSchema = z.object({ ip_pool_id: z.number().int().min(1) })

const openPortSchema = z.object({
  public_port: z.number().int().min(1).max(65535).optional(),
  private_port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  label: z.string().max(64).optional()
})

const egressSchema = z.object({ enabled: z.boolean() })
const consoleTicketSchema = z.object({ kind: z.enum(['vnc', 'ssh']) })

const VM_COLUMNS = [
  'vms.id', 'vms.libvirt_uuid', 'vms.name', 'vms.owner_user_id', 'vms.template_id',
  'vms.os_family', 'vms.os_name', 'vms.remote_port', 'vms.os_detected_at',
  'vms.vcpus', 'vms.memory_mb', 'vms.disk_gb', 'vms.ip_pool_id', 'vms.mac_address',
  'vms.bridge', 'vms.network_bridge_id', 'vms.private_ip', 'vms.internet_egress',
  'vms.admin_suspended', 'vms.suspend_reason', 'vms.vnc_port',
  'vms.managed', 'vms.last_known_state', 'vms.state_synced_at', 'vms.created_at', 'vms.updated_at',
  'vms.plan_id', 'vms.hourly_rate', 'vms.billing_exempt',
  'users.email as owner_email', 'ip_pool.ip_address', 'ip_pool.prefix_len', 'ip_pool.gateway', 'ip_pool.mtu',
  'os_templates.name as template_name', 'os_templates.os_family as template_os_family',
  'plans.name as plan_name',
  'network_bridges.name as bridge_name', 'network_bridges.mode as bridge_mode',
  'network_bridges.mtu as bridge_mtu', 'network_bridges.gateway_ip as bridge_gateway'
]

function shape (row) {
  if (!row) return null
  const {
    owner_user_id: ownerId, owner_email: ownerEmail,
    ip_pool_id: ipId, ip_address: ip, prefix_len: poolPrefix, gateway, mtu,
    template_id: templateId, template_name: templateName, template_os_family: templateOsFamily,
    network_bridge_id: bridgeId, bridge_name: bridgeName, bridge_mode: bridgeMode,
    bridge_mtu: bridgeMtu, bridge_gateway: bridgeGateway,
    private_ip: privateIp,
    plan_id: planId, plan_name: planName, hourly_rate: hourlyRate, billing_exempt: billingExempt,
    ...rest
  } = row

  const effectiveIp = ip || privateIp || null

  // Lo que el HUESPED tiene que tener configurado adentro. NO es `effective_ip`:
  // con NAT 1:1 la publica vive en el HOST y adentro va siempre la privada.
  //
  // La invariante que lo hace tan simple: una VM `nat_shared` SIEMPRE tiene
  // privada ("su direccion estable, la que conoce el huesped") y una legacy
  // `dedicated_ip` NUNCA la tiene, asi que alcanza con dar vuelta la precedencia
  // de `effective_ip`.
  //
  // Escribirle la publica a una VM NAT la deja SIN RED y de la peor manera: el
  // huesped responde ARP por una IP que el host rutea a otro bridge, nadie
  // contesta por la privada, y el DNAT entrega a una direccion que ya no existe.
  // El panel sigue mostrando todo bien.
  const guestIp = privateIp || ip || null
  const guestGateway = privateIp ? (bridgeGateway || gateway) : (gateway || bridgeGateway)
  // /32 en los dos modos. En NAT no es el prefijo de la subred del bridge sino
  // el que se le inyecta al huesped: con /24 las VMs quedarian on-link entre si
  // y el firewall este-oeste no llegaria a evaluarse (ver vmProvisioning).
  const effectivePrefix = ip ? (poolPrefix || 32) : (privateIp ? 32 : null)
  const effectiveGateway = gateway || bridgeGateway || null
  const effectiveMtu = mtu || bridgeMtu || null

  return {
    ...rest,
    admin_suspended: Boolean(rest.admin_suspended),
    managed: Boolean(rest.managed),
    internet_egress: Boolean(rest.internet_egress),
    owner: { id: ownerId, email: ownerEmail },
    template: templateId ? { id: templateId, name: templateName, os_family: templateOsFamily } : null,
    // Sin plan, la VM es "a medida". La tarifa se manda igual: es lo que
    // realmente paga, y no tiene por que coincidir con el precio actual del
    // plan del que salio.
    plan: planId ? { id: planId, name: planName } : null,
    hourly_rate: Number(hourlyRate),
    billing_exempt: Boolean(billingExempt),
    network: {
      bridge_id: bridgeId,
      bridge_name: bridgeName,
      mode: bridgeMode,
      ip_pool_id: ipId,
      ip_address: ip || null,
      prefix_len: effectivePrefix,
      netmask: effectivePrefix ? cloudInit.prefixToNetmask(effectivePrefix) : null,
      gateway: effectiveGateway,
      mtu: effectiveMtu,
      private_ip: privateIp || null,
      effective_ip: effectiveIp,
      guest_ip: guestIp,
      guest_gateway: guestGateway,
      bridge: rest.bridge
    }
  }
}

function baseQuery () {
  return db('vms')
    .join('users', 'users.id', 'vms.owner_user_id')
    .leftJoin('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .leftJoin('os_templates', 'os_templates.id', 'vms.template_id')
    .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .leftJoin('plans', 'plans.id', 'vms.plan_id')
}

/** Un usuario sin `vms.read.all` solo ve las suyas. */
function scopeToActor (query, user) {
  if (!hasPermission(user, 'vms.read.all')) query.where('vms.owner_user_id', user.id)
  return query
}

async function loadVm (id) {
  const row = await baseQuery().where('vms.id', id).select(VM_COLUMNS).first()
  if (!row) throw ApiError.notFound(`No existe la VM ${id}`)
  return row
}

/** Exige `allPerm`, o `ownPerm` + ser el dueno. */
function assertVmAccess (user, vm, ownPerm, allPerm) {
  if (hasPermission(user, allPerm)) return
  if (hasPermission(user, ownPerm) && vm.owner_user_id === user.id) return
  throw ApiError.forbidden(`Se requiere el permiso "${allPerm}", o "${ownPerm}" sobre una VM propia`)
}

router.get('/', authorizeAny('vms.read.own', 'vms.read.all'), validate(listQuerySchema, 'query'), asyncHandler(async (req, res) => {
  const q = req.validatedQuery
  const page = pagination(q)

  const filtered = () => {
    const query = scopeToActor(baseQuery(), req.user)
    if (q.owner_id) query.where('vms.owner_user_id', q.owner_id)
    if (q.managed !== undefined) query.where('vms.managed', q.managed === 'true')
    return query
  }

  const [{ total }] = await filtered().count({ total: 'vms.id' })
  const rows = await filtered().select(VM_COLUMNS).orderBy('vms.id').limit(page.limit).offset(page.offset)

  return ok(res, rows.map(shape), pageMeta(page, Number(total)))
}))

router.get('/:id', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const row = await scopeToActor(baseQuery(), req.user).where('vms.id', Number(req.params.id)).select(VM_COLUMNS).first()
  if (!row) throw ApiError.notFound(`No existe la VM ${req.params.id}`)

  const liveState = await hostInventory.domainState(row.name).catch(() => null)
  return ok(res, { ...shape(row), live_state: liveState })
}))

// --- Alta, edicion y baja ----------------------------------------------------

router.post('/', authorize('vms.create'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body

  let ownerId = req.user.id
  if (body.owner_user_id && body.owner_user_id !== req.user.id) {
    if (!hasPermission(req.user, 'vms.update.all')) throw ApiError.forbidden('No podes crear VMs para otro usuario')
    ownerId = body.owner_user_id
  }

  // Elegir una IP puntual del pool es una atribucion de administrador. Un
  // usuario comun recibe la primera libre automaticamente (ver createVm).
  if (body.ip_pool_id && !hasPermission(req.user, 'ippool.read')) {
    throw ApiError.forbidden('No podes elegir la IP publica: se asigna automaticamente')
  }

  // Elegir el bridge a mano es atribucion de quien puede verlos. Sin esto, un
  // usuario comun podia mandar cualquier `network_bridge_id` -- el handler nunca
  // miraba el `mode` del bridge pedido -- y saltearse tanto el default como el
  // cargo de la IP publica.
  if (body.network_bridge_id && !hasPermission(req.user, 'network.bridges.read')) {
    throw ApiError.forbidden('No podés elegir el bridge de red: usá "public_ip" para pedir una IP pública dedicada')
  }

  // Pedir una IP concreta del pool y a la vez "sin IP publica" es una
  // contradiccion, no un default que haya que resolver en silencio.
  if (body.ip_pool_id && body.public_ip === false) {
    throw ApiError.badRequest('Pediste una IP del pool y a la vez "sin IP pública": elegí una de las dos')
  }

  // Notar que pedir `public_ip: true` NO requiere permiso: no es una atribucion,
  // es una compra. Lo que la limita es el saldo (`assertCanAfford` ya calcula la
  // tarifa con la IP incluida) y que queden IPs libres en el pool.

  // Salirse del catalogo es atribucion de quien lo administra: el precio de una
  // VM a medida no sale de un plan sino de los precios por unidad, y dejar que
  // cualquiera arme su propio tamano equivale a dejarlo fijar su propia factura.
  if (!body.plan_id && !hasPermission(req.user, 'plans.manage')) {
    throw ApiError.forbidden('Tenés que elegir un plan del catálogo')
  }

  // Crear una VM sin cargo es la misma atribucion que fijar los precios del
  // catalogo: decidir cuanto vale algo, y decidir que no vale nada, son la
  // misma decision. Sin este control, cualquiera se autoexime.
  if (body.billing_exempt && !hasPermission(req.user, 'plans.manage')) {
    throw ApiError.forbidden('No podés crear VMs sin cargo')
  }

  if (await db('vms').where({ name: body.name }).first()) {
    throw ApiError.conflict(`Ya existe una VM llamada "${body.name}"`)
  }

  const {
    row,
    initial_password: initialPassword,
    initial_user: initialUser,
    provisioning_notes: notes,
    obfuscated_ssh_port: sshPort,
    access_port: accessPort
  } = await vmProvisioning.createVm({ ownerId, body })

  await audit.record(req, { action: 'vm.create', targetType: 'vm', targetId: row.id, details: { name: body.name, template_id: body.template_id, owner_user_id: ownerId } })

  const full = await loadVm(row.id)

  // Aviso al dueño. **SIN la contraseña**, y es deliberado: `secretBox` declara
  // que el panel no guarda credenciales recuperables, y `vmProvisioning` que el
  // cartel de credenciales no debe ofrecer un destino externo. Mandarla por
  // correo la dejaria en un buzon para siempre, y ademas quedaria en claro en
  // `mail_queue.variables` hasta que la poda la borre.
  await avisarPorCorreo(ownerId, 'vm.created', (dueño) => ({
    full_name: dueño.full_name,
    vm_name: full.name,
    vm_ip: full.network?.effective_ip || full.private_ip || full.ip_address || '—',
    vm_user: initialUser || 'root',
    vm_port: String(accessPort || sshPort || '—'),
    vm_url: `${config.mail.panelPublicUrl || ''}/vms/${full.id}`
  }))
  return created(res, {
    ...shape(full),
    initial_password: initialPassword,
    initial_user: initialUser,
    provisioning_notes: notes,
    // `obfuscated_ssh_port` solo lleva valor cuando el puerto es realmente
    // ofuscado (VM con IP publica). `access_port` es el puerto de acceso en
    // cualquiera de los dos modos: en NAT es el 22/3389 real, alcanzable solo
    // desde la red interna.
    obfuscated_ssh_port: sshPort,
    access_port: accessPort
  })
}))

router.patch('/:id', authorizeAny('vms.update.own', 'vms.update.all'), validate(editSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.update.own', 'vms.update.all')

  // Poner los recursos a mano es salirse del catalogo, y el precio de una VM a
  // medida no sale de un plan sino de los valores por unidad: dejar que
  // cualquiera arme su propio tamaño equivale a dejarlo fijar su factura. El
  // mismo criterio que en el alta.
  const aMedida = req.body.vcpus !== undefined || req.body.memory_mb !== undefined || req.body.disk_gb !== undefined
  if (aMedida && !hasPermission(req.user, 'plans.manage')) {
    throw ApiError.forbidden('No podés poner recursos a medida: elegí un plan del catálogo')
  }

  const resultado = await vmProvisioning.editVm(vm, req.body)
  await audit.record(req, { action: 'vm.edit', targetType: 'vm', targetId: vm.id, details: req.body })

  return ok(res, {
    ...shape(await loadVm(vm.id)),
    // El cambio de red se escribe en frio: adentro del huesped se aplica recien
    // al encender, y el panel tiene que decirlo en vez de dejar al usuario
    // preguntandose por que la VM sigue con la IP vieja.
    network_changed: resultado.network_changed,
    renamed_from: resultado.renamed_from,
    notes: resultado.notes
  })
}))

/**
 * Que pasaria si se aplicara este cambio, SIN aplicarlo.
 *
 * Existe porque las consecuencias de editar no son obvias mirando el
 * formulario: la tarifa cambia, los puertos publicados pasan a ser internos (o
 * al reves), la VM sale del catalogo. Calcularlas en el frontend obligaria a
 * duplicar ahi las reglas de `billing` y de `switchNetwork`, que es exactamente
 * donde una copia se desincroniza.
 */
router.post('/:id/edit-preview', authorizeAny('vms.update.own', 'vms.update.all'), validate(editSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.update.own', 'vms.update.all')

  const patch = req.body
  const settings = await billing.getSettings()
  const teniaPublica = Boolean(vm.ip_pool_id)
  const quierePublica = patch.public_ip === undefined ? teniaPublica : Boolean(patch.public_ip)

  let plan = null
  let sizing = { vcpus: vm.vcpus, memory_mb: vm.memory_mb, disk_gb: vm.disk_gb }
  const problemas = []

  if (patch.plan_id) {
    plan = await db('plans').where({ id: patch.plan_id, enabled: true }).first()
    if (!plan) throw ApiError.notFound(`No existe el plan ${patch.plan_id} (o esta deshabilitado)`)
    if (plan.disk_gb < vm.disk_gb) {
      problemas.push(`El plan "${plan.name}" da ${plan.disk_gb} GB y la VM ya tiene ${vm.disk_gb} GB: el disco no se puede achicar.`)
    }
    sizing = { vcpus: plan.vcpus, memory_mb: plan.memory_mb, disk_gb: plan.disk_gb }
  } else if (patch.vcpus !== undefined || patch.memory_mb !== undefined || patch.disk_gb !== undefined) {
    sizing = {
      vcpus: patch.vcpus ?? vm.vcpus,
      memory_mb: patch.memory_mb ?? vm.memory_mb,
      disk_gb: patch.disk_gb ?? vm.disk_gb
    }
    if (sizing.disk_gb < vm.disk_gb) problemas.push('El disco no se puede achicar.')
  } else {
    plan = vm.plan_id ? await db('plans').where({ id: vm.plan_id }).first() : null
  }

  if (quierePublica && !teniaPublica) {
    const [{ libres }] = await db('ip_pool').where({ status: 'free' }).count({ libres: 'id' })
    if (Number(libres) === 0) problemas.push('No hay IPs públicas libres en el pool.')
  }
  if (vm.last_known_state !== 'shut off') problemas.push('La VM tiene que estar apagada para aplicar el cambio.')

  // Un cambio de red se escribe en frio, y la configuracion de ADENTRO del
  // huesped se aplica al encender, por el guest agent. Si el agente no esta, la
  // VM va a arrancar con la red vieja y sin salida, y el panel no va a poder
  // arreglarla: solo queda entrar por la consola VNC y configurarla a mano.
  //
  // Es un aviso, no un impedimento: puede ser exactamente lo que el usuario
  // quiere hacer, y bloquearlo lo dejaria sin forma de mover una VM cuyo agente
  // se rompio. Pero tiene que saberlo ANTES, no descubrirlo con la VM aislada.
  const avisos = []
  if (quierePublica !== teniaPublica) {
    const agente = await guestAgent.isResponsive(vm.name).catch(() => false)
    if (!agente) {
      avisos.push(
        'El agente invitado no responde. La red de adentro de la VM se aplica al encender y necesita ese agente: ' +
        'si no vuelve, la VM va a arrancar con la configuración vieja y sin salida, y vas a tener que arreglarla ' +
        'a mano desde la consola VNC.'
      )
    }
  }

  const nextRate = vm.billing_exempt
    ? 0
    : billing.rateFor({
      plan,
      vcpus: sizing.vcpus,
      memoryMb: sizing.memory_mb,
      diskGb: sizing.disk_gb,
      hasPublicIp: quierePublica,
      exempt: Boolean(vm.billing_exempt)
    }, settings)

  // Que le pasa a cada puerto. Es lo menos evidente del cambio de red.
  //
  // Esto describia el modelo viejo, donde quitar la publica convertia los
  // forwards en reglas hacia la red interna. Hoy `editVm` los BORRA, y una VM
  // sin publica no tiene puertos ni puede tenerlos: sigue siendo alcanzable
  // entera desde sus origenes de confianza -- las otras maquinas de su dueño y
  // las redes VPN que la autoricen --, y eso no pasa por esta lista.
  const forwards = await db('vm_port_forwards').where({ vm_id: vm.id }).orderBy('id')
  const remotePort = networkEngine.puertoDeAcceso(vm.os_family)
  const puertos = forwards.map((pf) => {
    if (quierePublica === teniaPublica) return { ...pf, efecto: 'sin cambios' }
    if (!quierePublica) return { ...pf, efecto: 'se elimina: sin IP publica no hay nada que publicar' }
    return { ...pf, efecto: 'pasa a publicarse en internet' }
  })

  // Ganar la publica sortea el puerto de acceso (`provisionDefaultPorts`). En
  // una VM que hoy no tiene forwards -- el caso normal, porque sin publica no
  // puede tenerlos -- es lo unico que hay para anunciar, y es justo lo que el
  // usuario va a necesitar para entrar.
  if (quierePublica && !teniaPublica) {
    puertos.push({
      private_port: remotePort,
      protocol: 'tcp',
      kind: 'user',
      label: vm.os_family === 'windows' ? 'rdp-obfuscated' : 'ssh-obfuscated',
      efecto: 'se abre en un puerto publico sorteado'
    })
  }

  return ok(res, {
    aplicable: problemas.length === 0,
    problemas,
    avisos,
    plan: plan ? { id: plan.id, name: plan.name } : null,
    a_medida: !plan,
    recursos: sizing,
    // Lo que cambia es TENER o no una IP publica, no el bridge: toda VM vive en
    // la NAT compartida y la publica se agrega con NAT 1:1 encima. Esto viajaba
    // como 'dedicated_ip'|'nat_shared', que nombra otra cosa -- el modo del
    // bridge --, y esa confusion ya hizo que la pantalla de detalle anunciara
    // como privada una VM que si publicaba a internet.
    red: {
      tenia_publica: teniaPublica,
      tendra_publica: quierePublica,
      cambia: quierePublica !== teniaPublica
    },
    puertos,
    tarifa: {
      antes_por_hora: Number(vm.hourly_rate),
      despues_por_hora: nextRate,
      antes_por_mes: Number(vm.hourly_rate) * 730,
      despues_por_mes: nextRate * 730
    },
    renombra: patch.name && patch.name !== vm.name ? { de: vm.name, a: patch.name } : null
  })
}))

router.delete('/:id', authorizeAny('vms.delete.own', 'vms.delete.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.delete.own', 'vms.delete.all')

  await vmProvisioning.deleteVm(vm)
  await audit.record(req, { action: 'vm.delete', targetType: 'vm', targetId: vm.id, details: { name: vm.name } })

  await avisarPorCorreo(vm.owner_user_id, 'vm.deleted', (dueño) => ({
    full_name: dueño.full_name,
    vm_name: vm.name
  }))

  return noContent(res)
}))

/** Reasignar la IP publica: exclusivo de quien administra el pool. */
router.patch('/:id/ip', authorize('ippool.write'), validate(reassignIpSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  await vmProvisioning.reassignIp(vm, req.body.ip_pool_id)

  await audit.record(req, { action: 'vm.ip.reassign', targetType: 'vm', targetId: vm.id, details: { from: vm.ip_pool_id, to: req.body.ip_pool_id } })

  return ok(res, {
    ...shape(await loadVm(vm.id)),
    // La IP vive dentro del huesped (se inyecto por cloud-init al crear): el
    // panel cambia el ruteo y el firewall, pero la VM sigue con la vieja hasta
    // que se la reconfigure adentro.
    warning: 'La IP cambio en el panel y en el firewall, pero la VM la tiene fija adentro: reconfigurala por consola o recrea la VM.'
  })
}))

// --- Acciones de estado -------------------------------------------------------

router.post('/:id/start', authorizeAny('vms.power.own', 'vms.power.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.power.own', 'vms.power.all')
  if (vm.admin_suspended) throw ApiError.conflict('La VM esta suspendida administrativamente: no se puede encender')

  await libvirtDomain.startDomain(vm.name)
  await db('vms').where({ id: vm.id }).update({ last_known_state: 'running', state_synced_at: db.fn.now(), updated_at: db.fn.now() })

  // Reconciliar la red del huesped en CADA arranque, no solo despues de un
  // cambio. Es idempotente -- si la IP ya esta puesta no hace nada-- y de un
  // solo lugar cubre los tres casos en que la configuracion de adentro puede
  // haber quedado vieja: un cambio de red por `editVm` (que se escribe en frio
  // y no puede tocar el huesped apagado), un `reassignIp` (que hasta ahora
  // cambiaba la IP en la base y en el firewall y dejaba la VM sin red, sin que
  // nada lo dijera) y un cloud-init/cloudbase-init que no aplico lo suyo.
  //
  // En segundo plano a proposito: encender tiene que responder ya, y esto
  // espera a que arranque el sistema operativo.
  const net = shape(vm).network
  if (net.guest_ip) {
    guestNetwork.ensureNetworkInBackground(vm.name, vm.os_family, {
      ipAddress: net.guest_ip,
      prefixLen: net.prefix_len,
      gatewayIp: net.guest_gateway,
      mtu: net.mtu || config.infra.mtu,
      dnsServers: config.infra.dnsServers
    })
  }

  await audit.record(req, { action: 'vm.start', targetType: 'vm', targetId: vm.id })
  return ok(res, shape(await loadVm(vm.id)))
}))

router.post('/:id/shutdown', authorizeAny('vms.power.own', 'vms.power.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.power.own', 'vms.power.all')

  const state = await libvirtDomain.domainState(vm.name)
  if (state !== 'running') throw ApiError.conflict('La VM no esta encendida')

  const { stopped } = await libvirtDomain.shutdownDomain(vm.name)
  await db('vms').where({ id: vm.id }).update({
    last_known_state: stopped ? 'shut off' : vm.last_known_state,
    state_synced_at: db.fn.now(), updated_at: db.fn.now()
  })

  await audit.record(req, { action: 'vm.shutdown', targetType: 'vm', targetId: vm.id, details: { stopped } })
  return ok(res, { ...shape(await loadVm(vm.id)), pending: !stopped })
}))

router.post('/:id/poweroff', authorizeAny('vms.power.own', 'vms.power.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.power.own', 'vms.power.all')

  const state = await libvirtDomain.domainState(vm.name)
  if (state !== 'running') throw ApiError.conflict('La VM no esta encendida')

  await libvirtDomain.destroyDomain(vm.name)
  await db('vms').where({ id: vm.id }).update({ last_known_state: 'shut off', state_synced_at: db.fn.now(), updated_at: db.fn.now() })

  await audit.record(req, { action: 'vm.poweroff', targetType: 'vm', targetId: vm.id })
  return ok(res, shape(await loadVm(vm.id)))
}))

router.post('/:id/reboot', authorizeAny('vms.power.own', 'vms.power.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.power.own', 'vms.power.all')

  const state = await libvirtDomain.domainState(vm.name)
  if (state !== 'running') throw ApiError.conflict('La VM no esta encendida')

  await libvirtDomain.rebootDomain(vm.name)
  await db('vms').where({ id: vm.id }).update({ state_synced_at: db.fn.now(), updated_at: db.fn.now() })

  await audit.record(req, { action: 'vm.reboot', targetType: 'vm', targetId: vm.id })
  return ok(res, shape(await loadVm(vm.id)))
}))

router.post('/:id/suspend', authorize('vms.suspend'), validate(suspendSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))

  // Suspension ADMINISTRATIVA (mora, abuso, orden legal): apaga la VM y traba
  // el /start hasta que un admin la reanude. No es el `pause` de libvirt, que
  // solo congela la memoria y no sobrevive un reinicio del host.
  await libvirtDomain.stopForSuspension(vm.name)

  await db('vms').where({ id: vm.id }).update({
    admin_suspended: true, suspend_reason: req.body.reason || null,
    last_known_state: 'shut off', state_synced_at: db.fn.now(), updated_at: db.fn.now()
  })

  await audit.record(req, { action: 'vm.suspend', targetType: 'vm', targetId: vm.id, details: req.body })
  return ok(res, shape(await loadVm(vm.id)))
}))

router.post('/:id/resume', authorize('vms.suspend'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))

  // Reanudar una VM que sigue sin saldo es prometer algo que dura hasta el
  // proximo ciclo: `chargeCycle` corre cada minuto y la vuelve a suspender. El
  // dueno ve su maquina prenderse y apagarse sola, y el admin cree haberla
  // reanudado. Se comprueba antes y se contesta el 402 con el motivo real.
  //
  // Solo aplica a la suspension POR DEUDA: una VM suspendida a mano por abuso o
  // por un tema legal la reanuda un admin cuando corresponda, y el saldo no
  // tiene nada que ver con esa decision.
  if (vm.suspend_reason === billing.SUSPEND_REASON) {
    await billing.assertSolvent(vm.owner_user_id)
  }

  // Solo levanta la suspension administrativa; encender es una accion aparte
  // (el dueno decide cuando), asi el admin no arranca VMs ajenas sin querer.
  //
  // Pasa por `billing.liftSuspension` y no por un UPDATE suelto porque reanudar
  // tiene que reiniciar tambien el reloj de facturacion: si no, se le cobra al
  // dueno todo el tiempo que la VM estuvo suspendida, que es justo lo que no
  // devengó.
  await billing.liftSuspension([vm.id])

  // Reanudar una VM privada puede devolverle el destino a una red VPN que se
  // habia caido por quedarse sin maquinas. El ciclo lo detecta igual, pero
  // dentro de un minuto: hacerlo acá lo vuelve inmediato, que es lo que espera
  // quien acaba de apretar el boton.
  const vpn = await vpnEligibility.reconciliarSuspensiones()
  if (vpn.reanudadas.length) {
    await wgEngine.syncAllPeers().catch((err) =>
      console.error(`[vpn] no se pudieron reconciliar los peers tras reanudar ${vm.name}: ${err.message}`))
    await networkEngine.syncAllRules().catch((err) =>
      console.error(`[vpn] no se pudo reconciliar el firewall tras reanudar ${vm.name}: ${err.message}`))
  }

  await audit.record(req, { action: 'vm.resume', targetType: 'vm', targetId: vm.id })
  return ok(res, shape(await loadVm(vm.id)))
}))

router.post('/:id/transfer', authorize('vms.transfer'), validate(transferSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  if (req.body.to_user_id === vm.owner_user_id) throw ApiError.badRequest('La VM ya pertenece a ese usuario')

  await vmProvisioning.transferVm(vm, req.body.to_user_id)
  await audit.record(req, { action: 'vm.transfer', targetType: 'vm', targetId: vm.id, details: { from: vm.owner_user_id, to: req.body.to_user_id } })

  return ok(res, shape(await loadVm(vm.id)))
}))

// --- Red: puertos y egress ----------------------------------------------------

router.get('/:id/ports', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.read.own', 'vms.read.all')
  return ok(res, await networkEngine.listPorts(vm.id))
}))

router.post('/:id/ports', authorizeAny('network.ports.manage.own', 'network.ports.manage.all'), validate(openPortSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'network.ports.manage.own', 'network.ports.manage.all')

  const row = await networkEngine.openPort(vm.id, {
    publicPort: req.body.public_port, privatePort: req.body.private_port, protocol: req.body.protocol, label: req.body.label
  })
  await audit.record(req, { action: 'network.port.open', targetType: 'vm', targetId: vm.id, details: row })
  return created(res, row)
}))

router.delete('/:id/ports/:portId', authorizeAny('network.ports.manage.own', 'network.ports.manage.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'network.ports.manage.own', 'network.ports.manage.all')

  await networkEngine.closePort(vm.id, Number(req.params.portId), { allowSystem: hasPermission(req.user, 'network.ports.manage.system') })
  await audit.record(req, { action: 'network.port.close', targetType: 'vm', targetId: vm.id, details: { port_id: Number(req.params.portId) } })
  return noContent(res)
}))

router.patch('/:id/egress', authorizeAny('network.egress.toggle.own', 'network.egress.toggle.all'), validate(egressSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'network.egress.toggle.own', 'network.egress.toggle.all')

  await networkEngine.setEgress(vm.id, req.body.enabled)
  await audit.record(req, { action: 'network.egress.toggle', targetType: 'vm', targetId: vm.id, details: req.body })
  return ok(res, shape(await loadVm(vm.id)))
}))

/**
 * Progreso real del aprovisionamiento, para la barra del dialogo de alta.
 *
 * Es barato a proposito (un `virsh domstate`, un `guest-ping` y a lo sumo un
 * intento de TCP) porque el panel lo consulta cada pocos segundos mientras el
 * dialogo esta abierto.
 */
router.get('/:id/provisioning', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.read.own', 'vms.read.all')

  return ok(res, await provisioningStatus.status(vm))
}))

/**
 * Detalle de red para la pestana "Red": adaptadores con su IP, mascara,
 * gateway y MTU. Se combinan dos fuentes porque ninguna alcanza sola:
 *  - el guest agent da los nombres reales de los adaptadores y la mascara que
 *    efectivamente tiene puesta el huesped;
 *  - la base da el gateway y el MTU, que el huesped no reporta.
 * Si el agente no responde (VM apagada o sin agente) se devuelve igual la vista
 * de la base, marcada con `source: 'panel'`.
 */
/**
 * Consumo real de la VM: cuanto de lo asignado esta usando ahora mismo.
 *
 * Va aparte de `GET /vms/:id` y no adentro a proposito. Es un proceso externo
 * (`virsh domstats`) mas, cada tanto, una consulta al guest agent, contra el
 * sub-milisegundo de la fila en la base: meterlo ahi le pondria ese costo a
 * TODA la pagina de detalle, al listado y al buscador. Asi, la vista de recursos
 * lo pide sola y el resto del panel sigue siendo instantaneo.
 *
 * El estado NO se consulta aparte: `domstats --state` ya lo trae, y el
 * `virsh domstate` que habia aca era un cuarto proceso preguntando lo mismo.
 */
router.get('/:id/usage', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.read.own', 'vms.read.all')

  return ok(res, await vmUsage.forVm(vm))
}))

router.get('/:id/network', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.read.own', 'vms.read.all')

  const shaped = shape(vm)
  const net = shaped.network
  const guestIfaces = await guestAgent.networkInterfaces(vm.name)

  let adapters
  if (guestIfaces && guestIfaces.length) {
    adapters = guestIfaces
      // El loopback no aporta nada en esta pantalla.
      .filter((i) => i.name !== 'lo' && !/loopback/i.test(i.name))
      .map((iface) => {
        const v4 = iface.addresses.find((a) => a.family === 'ipv4')
        const isPrimary = iface.mac && vm.mac_address &&
          iface.mac.toLowerCase() === vm.mac_address.toLowerCase()
        return {
          name: iface.name,
          mac: iface.mac,
          ip_address: v4 ? v4.address : null,
          prefix_len: v4 ? v4.prefix_len : null,
          netmask: v4 ? cloudInit.prefixToNetmask(v4.prefix_len) : null,
          // Gateway y MTU no vienen del agente: son datos del panel y aplican
          // al adaptador conectado al bridge de la VM.
          gateway: isPrimary ? net.gateway : null,
          mtu: isPrimary ? net.mtu : null,
          bridge: isPrimary ? net.bridge_name : null,
          ipv6: iface.addresses.filter((a) => a.family === 'ipv6').map((a) => `${a.address}/${a.prefix_len}`),
          primary: Boolean(isPrimary)
        }
      })
  } else {
    adapters = net.guest_ip
      ? [{
          name: 'eth0',
          mac: vm.mac_address,
          ip_address: net.guest_ip,
          prefix_len: net.prefix_len,
          netmask: net.netmask,
          gateway: net.guest_gateway,
          mtu: net.mtu,
          bridge: net.bridge_name,
          ipv6: [],
          primary: true
        }]
      : []
  }

  return ok(res, {
    source: guestIfaces && guestIfaces.length ? 'guest-agent' : 'panel',
    guest_agent: Boolean(guestIfaces),
    mode: net.mode,
    bridge: net.bridge_name,
    gateway: net.gateway,
    mtu: net.mtu,
    dns_servers: config.infra.dnsServers,
    adapters
  })
}))

/**
 * Reaplica la configuracion de red dentro del huesped (hoy solo Windows).
 *
 * Es la salida manual para una VM que arranco sin red: comprueba por el guest
 * agent si la IP esperada esta puesta y, si no, la aplica. Idempotente.
 */
router.post('/:id/network/reapply', authorizeAny('vms.update.own', 'vms.update.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.update.own', 'vms.update.all')

  const net = shape(vm).network
  if (!net.guest_ip) throw ApiError.badRequest('La VM no tiene una IP asignada')
  if (vm.os_family !== 'windows') {
    throw ApiError.badRequest('Solo aplica a VMs Windows: en Linux la red la reconfigura cloud-init')
  }

  // Plazo corto: es una accion interactiva, la VM ya deberia estar arrancada.
  const result = await windowsNetwork.ensureNetwork(vm.name, {
    ipAddress: net.guest_ip,
    prefixLen: net.prefix_len,
    gatewayIp: net.guest_gateway,
    mtu: net.mtu || config.infra.mtu,
    dnsServers: config.infra.dnsServers
  }, { timeoutMs: 45_000 })

  await audit.record(req, { action: 'vm.network.reapply', targetType: 'vm', targetId: vm.id, details: result })

  if (result.status === 'fallo' || result.status === 'sin-agente') {
    throw ApiError.badRequest(`No se pudo reaplicar la red: ${result.detail}`)
  }
  return ok(res, result)
}))

// --- Sistema operativo y vias de acceso ---------------------------------------

/** Fuerza una redeteccion del SO (la UI la ofrece cuando quedo en `unknown`). */
router.post('/:id/detect-os', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.read.own', 'vms.read.all')

  const result = await osDetect.detectAndPersist(vm, vm.template_os_family || null)

  return ok(res, { ...result, vm: shape(await loadVm(vm.id)) })
}))

/**
 * Que vias de acceso ofrecer para esta VM y con que datos. Es lo que le permite
 * al frontend mostrar RDP en Windows y SSH en Linux en vez de ofrecer las dos y
 * que el usuario elija mal (el bug que generaba el "error de autenticacion" al
 * apuntar un cliente RDP contra un huesped Linux).
 */
router.get('/:id/connection', authorizeAny('console.own', 'console.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'console.own', 'console.all')

  const shaped = shape(vm)
  const publicIp = shaped.network.ip_address
  // Sin filtrar por `kind`: el forward de acceso se crea como 'user' (ver
  // networkEngine.provisionDefaultPorts) y filtrar por 'system' hacia que este
  // endpoint anunciara siempre el 3389/22 en vez del puerto real.
  //
  // Se piden los dos por separado y no uno segun `vm.os_family`, porque con
  // 'unknown' se ofrecen AMBOS metodos: una sola busqueda devolveria el forward
  // del 22 y el metodo RDP anunciaria el puerto del SSH.
  const [rdpForward, sshForward] = await Promise.all([
    networkEngine.accessForward(vm.id, 'windows'),
    networkEngine.accessForward(vm.id, 'linux')
  ])

  const template = vm.template_id ? await db('os_templates').where({ id: vm.template_id }).first() : null
  const defaultUser = template && template.default_user
    ? template.default_user
    : (vm.os_family === 'windows' ? 'Administrator' : 'vpscp')

  const running = shaped.last_known_state === 'running'
  // Una VM en NAT compartida no es alcanzable desde internet: no hay comando ni
  // archivo .rdp que darle al usuario, y su unico acceso son las dos consolas
  // del panel.
  const reachable = Boolean(publicIp)

  const methods = []

  // VNC siempre: es out-of-band, funciona aunque la red del huesped este rota.
  methods.push({ type: 'vnc', label: 'Consola VNC', available: running, in_browser: true })

  if (vm.os_family === 'windows' || vm.os_family === 'unknown') {
    // Un forward cerrado a mano no esta en nftables: anunciarlo como disponible
    // manda al usuario contra un puerto que no responde.
    const cerrado = Boolean(rdpForward && !rdpForward.enabled)
    methods.push({
      type: 'rdp',
      label: 'Escritorio remoto (RDP)',
      available: reachable && !cerrado,
      host: publicIp,
      port: rdpForward ? rdpForward.public_port : 3389,
      username: defaultUser,
      note: !reachable
        ? 'Esta VM no recibe conexiones desde internet: entrá por la consola VNC.'
        : (cerrado ? 'El puerto de acceso RDP está cerrado: volvé a abrirlo desde Puertos.' : undefined),
      recommended: vm.os_family === 'windows' && reachable && !cerrado
    })
  }

  if (vm.os_family === 'linux' || vm.os_family === 'unknown') {
    // La terminal del panel NO es un cliente SSH: es la consola serie de libvirt
    // (ver services/serialConsole.js), tan out-of-band como el VNC. Por eso
    // `available` mira si la VM esta encendida y no si tiene IP publica: sin esa
    // distincion, una VM NAT mostraba el boton "Abrir" deshabilitado sobre una
    // consola que funciona perfectamente.
    //
    // `host` en null es lo que hace que el panel no muestre un `ssh usuario@ip`
    // que no anda desde ningun lado donde el usuario este.
    methods.push({
      type: 'ssh',
      label: reachable ? 'SSH' : 'Terminal del panel',
      available: running,
      host: reachable ? publicIp : null,
      port: reachable ? (sshForward ? sshForward.public_port : 22) : null,
      username: defaultUser,
      in_browser: true,
      note: reachable
        ? undefined
        : 'Consola serie del panel, out-of-band: anda aunque la VM no tenga red. Esta VM no es alcanzable desde internet, así que no hay un comando SSH externo.',
      recommended: vm.os_family === 'linux'
    })
  }

  return ok(res, {
    os_family: vm.os_family,
    os_name: vm.os_name,
    os_detected_at: vm.os_detected_at,
    methods
  })
}))

// --- Consolas -----------------------------------------------------------------

router.post('/:id/console/ticket', authorizeAny('console.own', 'console.all'), validate(consoleTicketSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'console.own', 'console.all')

  const state = await hostInventory.domainState(vm.name)
  if (state !== 'running') throw ApiError.conflict('La VM debe estar encendida para abrir una consola')

  const kind = req.body.kind
  const ticket = consoleTickets.issue(vm.id, kind, req.user.id)
  const proto = req.get('x-forwarded-proto') === 'https' || req.secure ? 'wss' : 'ws'
  const wsUrl = `${proto}://${req.get('host')}/ws/${kind}/${vm.id}?ticket=${ticket}`

  await audit.record(req, { action: 'vm.console.ticket', targetType: 'vm', targetId: vm.id, details: { kind } })
  return ok(res, { ticket, ws_url: wsUrl })
}))

/**
 * Archivo .rdp preconfigurado. Solo tiene sentido contra un huesped Windows:
 * generarlo para una VM Linux era exactamente lo que producia el "error de
 * autenticacion" reportado (el cliente RDP se conectaba a un puerto que no
 * habla RDP, o a nada).
 */
router.get('/:id/rdp', authorizeAny('console.own', 'console.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'console.own', 'console.all')

  if (!vm.ip_address) {
    throw ApiError.badRequest('Esta VM no tiene IP publica dedicada: no se puede generar un .rdp')
  }
  if (vm.os_family === 'linux') {
    throw ApiError.badRequest('Esta VM corre Linux: usa SSH o la consola VNC, no RDP')
  }

  // El puerto sale del helper de `networkEngine` -- el mismo que usa
  // `/connection` -- y no de una consulta propia: cuando esta ruta filtraba por
  // su cuenta se quedo atras del insert que la crea y sirvio el 3389 durante
  // meses. Ver networkEngine.accessForward.
  const fwd = await networkEngine.accessForward(vm.id, vm.os_family)

  // Un forward cerrado a mano no esta en nftables. Servir el 3389 igual seria
  // darle al usuario un archivo que no conecta y un error de red sin causa
  // visible; el motivo real lo sabe el panel y hay que decirlo.
  if (fwd && !fwd.enabled) {
    throw ApiError.badRequest('El puerto de acceso RDP de esta VM esta cerrado: volve a abrirlo desde Puertos')
  }

  const port = fwd ? fwd.public_port : 3389

  let username = 'Administrator'
  if (vm.template_id) {
    const tmpl = await db('os_templates').where({ id: vm.template_id }).first()
    if (tmpl && tmpl.default_user) username = tmpl.default_user
  }

  // `prompt for credentials:i:0` + `username:s:` deja el usuario precargado y
  // solo pide la contrasena. Con NLA activado en la plantilla, mandar el
  // usuario correcto es lo que evita el rechazo previo al handshake.
  const rdpContent = [
    `full address:s:${vm.ip_address}:${port}`,
    `username:s:${username}`,
    'prompt for credentials:i:0',
    'authentication level:i:2',
    'enablecredsspsupport:i:1',
    'administrative session:i:0',
    'screen mode id:i:2',
    'desktopwidth:i:1280',
    'desktopheight:i:800',
    'session bpp:i:32',
    'redirectclipboard:i:1',
    'audiomode:i:0',
    'compression:i:1',
    'bitmapcachepersistenable:i:1'
  ].join('\r\n') + '\r\n'

  await audit.record(req, { action: 'vm.console.rdp', targetType: 'vm', targetId: vm.id })

  res.set('Content-Type', 'application/x-rdp')
  res.set('Content-Disposition', `attachment; filename="${vm.name}.rdp"`)
  res.send(rdpContent)
}))

module.exports = router
