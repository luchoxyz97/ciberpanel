'use strict'

const express = require('express')
const bcrypt = require('bcrypt')
const { z } = require('zod')

const db = require('../db/knex')
const config = require('../config')
const hostInventory = require('../services/hostInventory')
const libvirtDomain = require('../services/libvirtDomain')
const vmProvisioning = require('../services/vmProvisioning')
const networkEngine = require('../services/networkEngine')
const consoleTickets = require('../services/consoleTickets')
const guestAgent = require('../services/guestAgent')
const windowsCredentials = require('../services/windowsCredentials')
const linuxCredentials = require('../services/linuxCredentials')
const diskImage = require('../services/diskImage')
const guestNetwork = require('../services/guestNetwork')
const osDetect = require('../services/osDetect')
const provisioningStatus = require('../services/provisioningStatus')
const templatePublish = require('../services/templatePublish')
const templateKit = require('../services/templateKit')
const vmTyping = require('../services/vmTyping')
const vmUsage = require('../services/vmUsage')
const vmState = require('../services/vmState')
const cloudInit = require('../services/cloudInit')
const mailer = require('../services/mailer')
const mailQueue = require('../services/mailQueue')
const audit = require('../middleware/audit')
const sesiones = require('../services/sesiones')
const vencimientoDeVms = require('../services/vencimientoDeVms')
const { authenticate, authorize, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, accepted, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()


/**
 * Arma el aviso de alta.
 *
 * Una sola plantilla, porque en el ciber hay un solo caso: la maquina no se
 * alcanza desde afuera. No se publica ningun puerto ni existe la IP dedicada,
 * asi que no hay direccion publica que anunciar ni puerto sorteado que decir.
 * Lo unico que el aviso tiene que llevar es con que usuario y con que
 * contraseña se entra, y desde donde -- la consola del panel.
 *
 * Devuelve `[templateKey, armarVariables]` para desestructurar en
 * `avisarPorCorreo`.
 */
function mailAltaDeVm (vm, { initialUser, initialPassword }) {
  // `shape()` y no la fila cruda de `loadVm`: es quien arma `network`, con la
  // precedencia correcta de `guest_ip` (la privada, la que va adentro del
  // huesped). Leer `full.network` de la fila cruda da `undefined` -- ahi las
  // columnas estan al ras-- y con optional chaining eso no explota: se degrada
  // en silencio a una direccion en blanco.
  const { network: net, name, id } = shape(vm)

  return ['vm.created.private', (dueño) => ({
    full_name: dueño.full_name,
    vm_name: name,
    vm_user: initialUser || 'root',
    vm_password: initialPassword || '',
    vm_private_ip: net.guest_ip || '—',
    vm_url: `${config.mail.panelPublicUrl || ''}/vms/${id}`
  })]
}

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

// El tamano se escribe a mano, los tres numeros. Antes se podia elegir en cambio
// un plan del catalogo; el catalogo se fue con el ciber, donde el tamano de una
// sesion lo fija su clase de servicio y esta ruta es la del administrador.
const createSchema = z.object({
  name: nameSchema,
  template_id: z.number().int().optional(),
  // VM sin sistema operativo, para instalar a mano desde un ISO. Requiere
  blank: z.boolean().optional().default(false),
  vcpus: z.number().int().min(1).max(64).optional(),
  memory_mb: z.number().int().min(256).optional(),
  disk_gb: z.number().int().min(1).optional(),
  owner_user_id: z.number().int().min(1).optional(),
  ssh_public_key: z.string().min(1).max(4096).optional(),
  // Como pide su red un usuario comun: un booleano, no un id de bridge. Ausente
  // o `false` = IP privada con NAT compartida, que es el default.
  //
  // Es deliberado que NO sea `network_bridge_id`: un usuario comun no puede leer
  // `/network/bridges` -- es `network.bridges.read`, un permiso de
  // infraestructura -- asi que pedirle un id era pedirle un dato que no tiene
  // forma de conocer. Ademas el id es topologia: mañana puede haber tres bridges
  // NAT y la decision del usuario sigue siendo la misma, "con IP publica o sin
  // ella".
  network_bridge_id: z.number().int().min(1).optional(),
  // VM sin cargo, para infraestructura propia. Requiere `settings.manage`: se
  // elige el permiso de
  // superadmin y no uno de VMs porque decidir que algo no consume del
  // presupuesto es una atribucion de quien administra el host, no de quien
  // administra maquinas.
  billing_exempt: z.boolean().optional(),
  // La excepcion del superadministrador a la regla de cuentas de prueba: "se
}).refine(
  // Una u otra, nunca las dos ni ninguna. "Las dos" no tiene desempate posible
  // (¿instala la plantilla o la deja vacía?) y "ninguna" era el request que
  // antes fallaba solo, cuando `template_id` era obligatorio.
  (v) => v.blank !== Boolean(v.template_id),
  {
    message: 'Indicá una plantilla (template_id) o "blank": true para una VM vacía, no las dos ni ninguna',
    path: ['template_id']
  }
).refine(
  // Sin cloud-init no hay quien lea la clave: aceptarla sería prometer un acceso
  // que no va a existir.
  (v) => !(v.blank && v.ssh_public_key),
  { message: 'ssh_public_key no aplica a una VM vacía: no hay cloud-init que la consuma', path: ['ssh_public_key'] }
).refine(
  (v) => v.blank || (v.vcpus && v.memory_mb && v.disk_gb),
  { message: 'Indicá los tres recursos: vcpus, memory_mb y disk_gb' }
)

/**
 * Publicar una VM como plantilla.
 *
 * Los campos son los mismos que `os_templates` -- el formulario es el de
 * «Plantillas -> Nueva» ya relleno por el preflight-- menos `image_path`, que es
 * justamente lo que este endpoint viene a NO pedirle a nadie: la ruta la decide
 * el servidor y por eso no se acepta del cliente.
 */
const publishTemplateSchema = z.object({
  name: z.string().min(1).max(128),
  os_family: z.enum(['linux', 'windows']),
  os_variant: z.string().max(64).nullable().optional(),
  windows_branch: z.enum(['client', 'server']).nullable().optional(),
  provisioner: z.enum(['cloud-init', 'cloudbase-init', 'none']),
  min_disk_gb: z.number().int().min(1),
  min_memory_mb: z.number().int().min(256),
  default_user: z.string().max(64).nullable().optional(),
  enabled: z.boolean().optional(),
  // En que clase se ofrece la imagen publicada. Se pregunta ACA y no despues
  // porque la conversion tarda minutos y quien la lanzo ya se fue: si la
  // decision no viaja con el pedido, la imagen aterriza sin ofrecerse a nadie y
  // hay que acordarse de volver a la pantalla a marcarla.
  en_gratis: z.boolean().optional(),
  en_paga: z.boolean().optional(),
  // Republicar: escribe un archivo NUEVO y le cambia el `image_path` a esta
  // fila. El archivo anterior no se toca, porque las VMs ya creadas cuelgan de el.
  replace_template_id: z.number().int().min(1).nullable().optional()
})

/** Texto a tipear adentro de la VM, o una tecla con nombre propio. */
const typeSchema = z.object({
  text: z.string().min(1).max(vmTyping.MAX_CARACTERES).optional(),
  key: z.enum(Object.keys(vmTyping.ESPECIALES)).optional()
}).refine((v) => Boolean(v.text) !== Boolean(v.key), {
  message: 'Mandá "text" o "key", uno de los dos',
  path: ['text']
})

// Edicion de una VM ya creada: los tres recursos y el nombre. Todo con la VM
// apagada -- ver `vmProvisioning.editVm`.
const editSchema = nonEmptyPatch(z.object({
  vcpus: z.number().int().min(1).max(64).optional(),
  memory_mb: z.number().int().min(256).optional(),
  disk_gb: z.number().int().min(1).optional(),
  name: nameSchema.optional(),
  // Ver el mismo par de campos en `createSchema`.
}))



// `confirm` tiene que ser el nombre exacto de la VM. Va en el body y lo valida
// el servidor porque reinstalar destruye el disco entero: la confirmacion del
// dialogo no cubre una llamada directa a la API.
const reinstallSchema = z.object({
  confirm: z.string().min(1).max(64),
  // Se acepta para no dejar sin su clave a una VM que se creo con una. La
  // contrasena se genera igual (ver `buildSeed({ forcePassword })`).
  ssh_public_key: z.string().min(1).max(4096).optional()
})

const passwordResetSchema = z.object({
  confirm: z.string().min(1).max(64),
  // Por si la VM tiene otro usuario administrativo que el de la plantilla.
  username: z.string().min(1).max(64).optional(),
  // Solo lo exige el backend cuando el actor NO es el dueno de la VM.
  current_password: z.string().min(1).max(200).optional()
})

const transferSchema = z.object({ to_user_id: z.number().int().min(1) })

const openPortSchema = z.object({
  public_port: z.number().int().min(1).max(65535).optional(),
  private_port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  label: z.string().max(64).optional()
})

/**
 * Un solo valor, y el campo se queda igual.
 *
 * Habia dos consolas --- la grafica y la terminal serie --- y quedo la grafica.
 * El `kind` sobrevive porque viaja adentro del ticket y el `upgrade` lo compara
 * contra la ruta del WebSocket: es lo que impide canjear en un canal un ticket
 * emitido para otro. Con un solo valor la comparacion es trivial, pero el dia
 * que haya un segundo canal ya esta puesta.
 */
const consoleTicketSchema = z.object({ kind: z.enum(['console']) })

const VM_COLUMNS = [
  'vms.id', 'vms.libvirt_uuid', 'vms.name', 'vms.owner_user_id', 'vms.template_id',
  'vms.os_family', 'vms.os_name', 'vms.os_detected_at',
  // Lo que se detecto y por que canal. `os_detected_source` es lo que permite
  // que la ficha diga «esto lo lei del disco» en vez de afirmar de mas.
  'vms.os_variant', 'vms.windows_branch', 'vms.os_detected_source',
  'vms.windows_credentials_status', 'vms.windows_credentials_detail', 'vms.windows_credentials_at',
  'vms.vcpus', 'vms.memory_mb', 'vms.disk_gb', 'vms.mac_address',
  'vms.bridge', 'vms.network_bridge_id', 'vms.private_ip',
  'vms.spice_port', 'vms.expira_at',
  'vms.sin_cargo', 'vms.sin_cargo_motivo',
  'sesiones.id as sesion_id', 'sesiones.vence_at as sesion_vence_at',
  'sesiones.sin_cargo as sesion_sin_cargo', 'sesiones.sin_cargo_motivo as sesion_sin_cargo_motivo',
  // El ISO montado y quien manda sobre el XML. Los dos los necesita la ficha:
  // el primero decide si el boton dice «Montar» o «Expulsar», y el segundo si
  // ese boton se muestra -- una VM adoptada del host no se puede tocar por aca.
  'vms.mounted_iso', 'vms.additions_montadas', 'vms.kit_iso_path', 'vms.xml_gestionado_por_panel',
  'vms.managed', 'vms.last_known_state', 'vms.state_synced_at', 'vms.created_at', 'vms.updated_at',
  'vms.billing_exempt',
  'users.email as owner_email',
  'os_templates.name as template_name', 'os_templates.os_family as template_os_family',
  // El usuario administrativo sale de la PLANTILLA (`ubuntu`, `debian`,
  // `almalinux`, `Administrator`), no de una constante: lo necesita el reseteo de
  // contrasena para saber a quien cambiarsela.
  'os_templates.default_user as template_default_user',
  'network_bridges.name as bridge_name', 'network_bridges.mode as bridge_mode',
  'network_bridges.mtu as bridge_mtu', 'network_bridges.gateway_ip as bridge_gateway'
]

function shape (row) {
  if (!row) return null
  const {
    owner_user_id: ownerId, owner_email: ownerEmail,
    template_id: templateId, template_name: templateName, template_os_family: templateOsFamily,
    template_default_user: templateDefaultUser,
    network_bridge_id: bridgeId, bridge_name: bridgeName, bridge_mode: bridgeMode,
    bridge_mtu: bridgeMtu, bridge_gateway: bridgeGateway,
    private_ip: privateIp,
    billing_exempt: billingExempt,
    windows_credentials_status: credStatus,
    windows_credentials_detail: credDetail,
    windows_credentials_at: credAt,
    sesion_id: sesionId, sesion_vence_at: sesionVenceAt,
    sesion_sin_cargo: sesionSinCargo, sesion_sin_cargo_motivo: sesionSinCargoMotivo,
    expira_at: expiraAt, sin_cargo: sinCargo, sin_cargo_motivo: sinCargoMotivo,
    ...rest
  } = row

  const effectiveIp = privateIp || null

  // Lo que el HUESPED tiene configurado adentro. Es la privada y no hay otra: el
  // ciber no entrega direcciones publicas. Se conserva el nombre `guest_ip`
  // aparte de `effective_ip` porque la ficha y la barra de progreso preguntan
  // cosas distintas --- "por donde se la alcanza" y "que tiene puesto adentro"---
  // y en su momento fueron dos numeros distintos.
  const guestIp = privateIp || null
  // La regla vive en `guestNetwork`: la comparten el alta, la reinstalacion y la
  // barra de progreso, y tres copias de lo mismo es una que se olvida de un caso
  // y configura la VM con la puerta de enlace equivocada.
  const guestGateway = guestNetwork.gatewayDelHuesped({ bridgeGateway })
  // /32 en los dos modos. En NAT no es el prefijo de la subred del bridge sino
  // el que se le inyecta al huesped: con /24 las VMs quedarian on-link entre si
  // y el firewall este-oeste no llegaria a evaluarse (ver vmProvisioning).
  const effectivePrefix = privateIp ? 32 : null
  const effectiveGateway = bridgeGateway || null
  const effectiveMtu = bridgeMtu || null

  return {
    ...rest,
    managed: Boolean(rest.managed),
    // MySQL devuelve 0/1: sin esto, un `=== true` del lado del panel daria falso
    // y el boton de ISO no aparecería nunca.
    xml_gestionado_por_panel: Boolean(rest.xml_gestionado_por_panel),
    // MySQL devuelve 0/1, igual que el de arriba: sin esto el interruptor de
    // complementos aparecería siempre apagado.
    additions_montadas: Boolean(rest.additions_montadas),
    owner: { id: ownerId, email: ownerEmail },
    // Solo cuando hay algo que decir: en Linux, y en las VMs anteriores a la
    // columna, va null y la UI no muestra nada.
    credentials: credStatus ? { status: credStatus, detail: credDetail || null, at: credAt || null } : null,
    template: templateId ? { id: templateId, name: templateName, os_family: templateOsFamily, default_user: templateDefaultUser || null } : null,
    billing_exempt: Boolean(billingExempt),
    /**
     * El reloj de ESTA maquina, la tenga o no.
     *
     * `expira_at` en null es lo normal en una maquina de trabajo: no vence. Con
     * fecha, el barrido la APAGA al llegar --- no la borra: tiene el trabajo de
     * alguien adentro, y borrar sola en una fecha es irreversible.
     *
     * `sin_cargo` congela ese vencimiento sin tocar la fecha. Van los dos
     * campos y no uno porque son dos preguntas distintas: cuando vence, y si ese
     * vencimiento se aplica hoy.
     */
    vencimiento: {
      expira_at: expiraAt || null,
      sin_cargo: Boolean(sinCargo),
      sin_cargo_motivo: sinCargoMotivo || null,
      // Ya pasada, con el beneficio puesto: es lo que hace que la pantalla pueda
      // avisar «si le sacás esto, se apaga en menos de un minuto».
      ya_vencida: Boolean(expiraAt && new Date(expiraAt).getTime() <= Date.now())
    },
    /**
     * La sesion del ciber a la que pertenece esta maquina, si pertenece a una.
     *
     * `null` en las de trabajo, que no tienen reloj. Cuando existe, `vence_at`
     * es la fecha REAL y sigue guardada aunque `sin_cargo` este puesto: por eso
     * se mandan las dos y no una sola. Quitar el «sin cargo» devuelve esa fecha
     * tal cual, y la pantalla puede decir de antemano si eso significa que la
     * maquina se apaga en un minuto.
     */
    sesion: sesionId
      ? {
          id: sesionId,
          vence_at: sesionVenceAt,
          sin_cargo: Boolean(sesionSinCargo),
          sin_cargo_motivo: sesionSinCargoMotivo || null
        }
      : null,
    network: {
      bridge_id: bridgeId,
      bridge_name: bridgeName,
      mode: bridgeMode,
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
    .leftJoin('os_templates', 'os_templates.id', 'vms.template_id')
    .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    // La sesion VIVA de esta maquina, si es de una. Las que crea un
    // administrador desde el panel no tienen ninguna, y ahi las tres columnas
    // vienen en null --- que es la forma de decir "esta no tiene reloj".
    //
    // `leftJoin` con la condicion adentro y no un `where`: con el filtro afuera,
    // el join se vuelve interno de hecho y el listado perderia todas las VMs sin
    // sesion, que hoy son las de trabajo.
    .leftJoin('sesiones', function () {
      this.on('sesiones.vm_id', '=', 'vms.id')
        .onIn('sesiones.estado', sesiones.VIVAS)
    })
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

/**
 * Rechaza cualquier accion mientras el panel tiene una operacion de sistema en
 * curso sobre esa VM.
 *
 * `beginOp` protege a las operaciones ENTRE SI -- crear, borrar, editar,
 * reinstalar-- porque todas pasan por el, pero las rutas de encendido no lo
 * llaman ni miran `last_known_state`. Sin este guard, un `POST /start` disparado
 * a mano (o por otra pestaña del panel) en medio de una reinstalacion arranca el
 * dominio justo cuando se le esta cambiando el disco por debajo: QEMU se queda
 * con el inode viejo y el usuario ve, como fantasma, el sistema que acaba de
 * borrar.
 */
function assertSinOperacionEnCurso (vm) {
  if (['provisioning', 'deleting'].includes(vm.last_known_state)) {
    throw ApiError.conflict('La VM tiene una operacion en curso: espera a que termine')
  }
}

/**
 * Una VM que el panel creo VACIA y a la que todavia no se le detecto nada: no
 * hay sistema operativo adentro.
 *
 * Se distingue de `os_family = 'unknown'` a secas, que es otra cosa: una VM
 * ADOPTADA del host antes de que corriera la deteccion SI tiene un sistema. Lo
 * que las separa es `xml_gestionado_por_panel` -- "la creo el panel"-- mas la
 * ausencia de plantilla.
 *
 * Cambia mas cosas de las que parece: que vias de consola se ofrecen, si se
 * puede restablecer una contrasena que no existe, y sobre todo como se apaga
 * (ver las rutas de encendido).
 */
function sinSistemaOperativo (vm) {
  return Boolean(vm.xml_gestionado_por_panel) && !vm.template_id && vm.os_family === 'unknown'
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

  // El listado salia solo de la base, y la base se quedaba vieja: una VM apagada
  // desde adentro del huesped seguia figurando encendida hasta que alguien la
  // tocaba. Un unico `virsh list --all` trae el estado de todas -- el costo no
  // crece con la cantidad de VMs-- y de paso corrige lo guardado, asi que abrir
  // esta pantalla es lo que cura el dato viejo en todo el panel.
  const estados = await vmState.estadoRealLote(rows)

  return ok(res, rows.map((row) => {
    const estado = estados.get(row.id) ?? row.last_known_state
    // Los dos campos, y con el mismo valor: `estadoRealLote` ya dejo ese estado
    // escrito en la base, asi que devolver el `last_known_state` que se leyo
    // ANTES de sincronizar seria informar como guardado algo que ya no lo es.
    return { ...shape(row), last_known_state: estado, live_state: estado }
  }), pageMeta(page, Number(total)))
}))

router.get('/:id', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const row = await scopeToActor(baseQuery(), req.user).where('vms.id', Number(req.params.id)).select(VM_COLUMNS).first()
  if (!row) throw ApiError.notFound(`No existe la VM ${req.params.id}`)

  // `estadoReal` ademas sincroniza: este endpoint ya preguntaba a libvirt y
  // tiraba la respuesta sin guardarla.
  const liveState = await vmState.estadoReal(row)

  // Si el agente contesta. La ficha lo necesita para no ofrecer acciones que van
  // a fallar seguro -- restablecer la contrasena de una VM encendida, o repararle
  // la red-- porque las dos entran EXCLUSIVAMENTE por ese canal.
  //
  // Con timeout corto y solo si la VM esta prendida: apagada la respuesta es
  // siempre "no" y no informa nada, y el default de 5 s se pagaria entero cada
  // vez que se abre una maquina sin agente, que es justo el caso a detectar. Un
  // agente vivo contesta en milisegundos.
  const guestAgentStatus = liveState === 'running'
    ? (await guestAgent.isResponsive(row.name, { timeoutS: 2 }) ? 'ok' : 'ausente')
    : 'desconocido'

  return ok(res, {
    ...shape(row),
    last_known_state: liveState,
    live_state: liveState,
    guest_agent: guestAgentStatus
  })
}))

// --- Alta, edicion y baja ----------------------------------------------------

router.post('/', authorize('vms.create'), validate(createSchema), asyncHandler(async (req, res) => {
  const body = req.body

  let ownerId = req.user.id
  if (body.owner_user_id && body.owner_user_id !== req.user.id) {
    if (!hasPermission(req.user, 'vms.update.all')) throw ApiError.forbidden('No podes crear VMs para otro usuario')
    ownerId = body.owner_user_id
  }



  // Crear una VM sin cargo es la misma atribucion que fijar los precios del
  // catalogo: decidir cuanto vale algo, y decidir que no vale nada, son la
  // misma decision. Sin este control, cualquiera se autoexime.
  if (body.billing_exempt && !hasPermission(req.user, 'settings.manage')) {
    throw ApiError.forbidden('No podés crear VMs sin cargo')
  }

  // Una VM vacia se entrega apagada, sin sistema operativo, sin credenciales y
  // sin puerto de acceso: no es un producto que un usuario pueda usar solo, es
  // una herramienta para instalar a mano. Mismo permiso que salirse del
  // Una VM vacia, sin sistema operativo, sirve para instalar desde un DVD --- el
  // camino para armar una plantilla de algo que no tiene imagen cloud. Es una
  // herramienta de quien administra y ademas evita el ticket previsible: "cree
  // una VM y no arranca".
  if (body.blank && !hasPermission(req.user, 'vms.read.all')) {
    throw ApiError.forbidden('Crear una VM vacía, sin sistema operativo, es una atribución de administrador')
  }

  if (await db('vms').where({ name: body.name }).first()) {
    throw ApiError.conflict(`Ya existe una VM llamada "${body.name}"`)
  }

  const {
    row,
    initial_password: initialPassword,
    initial_user: initialUser,
    provisioning_notes: notes,
  } = await vmProvisioning.createVm({ ownerId, body })

  await audit.record(req, { action: 'vm.create', targetType: 'vm', targetId: row.id, details: { name: body.name, template_id: body.template_id, owner_user_id: ownerId } })

  const full = await loadVm(row.id)

  // Aviso al dueño, CON la contraseña y con los accesos que le quedaron
  // habilitados. Ver el encabezado de `vm.created.*` en config/emailTemplates.js
  // sobre por que ahora la contraseña viaja en el cuerpo y cual es el costo.
  await avisarPorCorreo(ownerId, ...mailAltaDeVm(full, { initialUser, initialPassword }))
  return created(res, {
    ...shape(full),
    initial_password: initialPassword,
    initial_user: initialUser,
    provisioning_notes: notes
  })
}))

router.patch('/:id', authorizeAny('vms.update.own', 'vms.update.all'), validate(editSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.update.own', 'vms.update.all')



  // Ver el mismo control en `POST /vms`: la atribucion se comprueba aca, y si la
  // excepcion hacia falta lo decide `editVm` preguntando por el dueño.
  const resultado = await vmProvisioning.editVm(vm, req.body)
  await audit.record(req, { action: 'vm.edit', targetType: 'vm', targetId: vm.id, details: req.body })

  const actualizada = await loadVm(vm.id)

  return ok(res, {
    ...shape(actualizada),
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
 * formulario: el disco no se puede achicar y la VM tiene que estar apagada.
 * Calcularlas en el frontend obligaria a duplicar ahi reglas del servidor, que
 * es exactamente donde una copia se desincroniza.
 */
router.post('/:id/edit-preview', authorizeAny('vms.update.own', 'vms.update.all'), validate(editSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.update.own', 'vms.update.all')

  const patch = req.body
  let sizing = { vcpus: vm.vcpus, memory_mb: vm.memory_mb, disk_gb: vm.disk_gb }
  const problemas = []
  // Declarados juntos porque el mismo motivo puede caer en una lista o en la
  // otra segun quien mire: ver la excepcion de cuentas de prueba mas abajo.
  const avisos = []

  if (patch.vcpus !== undefined || patch.memory_mb !== undefined || patch.disk_gb !== undefined) {
    sizing = {
      vcpus: patch.vcpus ?? vm.vcpus,
      memory_mb: patch.memory_mb ?? vm.memory_mb,
      disk_gb: patch.disk_gb ?? vm.disk_gb
    }
    // El disco de un qcow2 crece pero no se achica: `qemu-img resize` a la baja
    // corrompe el sistema de archivos de adentro.
    if (sizing.disk_gb < vm.disk_gb) problemas.push('El disco no se puede achicar.')
  }

  // A libvirt y no a la base: `last_known_state` es un cache que solo escribian
  // las acciones del panel, asi que una VM apagada desde adentro del huesped
  // -- o con un apagado que se paso del timeout de 30 s, que con Windows es lo
  // normal-- quedaba figurando encendida para siempre y este aviso no se podia
  // sacar de encima nunca. Ver `services/vmState.js`.
  if ((await vmState.estadoReal(vm)) !== 'shut off') problemas.push('La VM tiene que estar apagada para aplicar el cambio.')


  return ok(res, {
    aplicable: problemas.length === 0,
    problemas,
    avisos,
    recursos: sizing,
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

/**
 * El reloj de una maquina: cuando vence, y si ese vencimiento se aplica.
 *
 * ------------------------------------------------------------------------
 * DOS COSAS EN UNA RUTA, Y SE PUEDEN MANDAR JUNTAS
 * ------------------------------------------------------------------------
 *
 *   `expira_at`   la fecha, o `null` para que no venza nunca.
 *   `sin_cargo`   si el vencimiento se aplica.
 *
 * Juntas porque el caso comun es hacer las dos de una: "vence el viernes, pero
 * por ahora se la dejo sin cargo". Separarlas obligaria a dos llamadas y a un
 * estado intermedio en el que la maquina se apaga entre una y otra.
 *
 * ------------------------------------------------------------------------
 * SE APLICA EN CALIENTE
 * ------------------------------------------------------------------------
 *
 * A diferencia de `PATCH /vms/:id`, esto NO exige la VM apagada. Son dos
 * columnas: no tocan el XML, ni el disco, ni la red. Y el momento en que uno
 * quiere regalar tiempo es justamente mientras la persona esta usando la
 * maquina.
 *
 * ------------------------------------------------------------------------
 * UNA FECHA YA PASADA APAGA EN EL ACTO
 * ------------------------------------------------------------------------
 *
 * Sin `sin_cargo`, claro. No se espera al barrido: ese minuto es una maquina
 * corriendo que ya se decidio que no corre mas. La respuesta lo dice en
 * `apagada`, para que la pantalla pueda explicarlo en vez de que la VM se caiga
 * sin motivo aparente.
 */
const vencimientoSchema = nonEmptyPatch(z.object({
  // ISO 8601 con huso. La pantalla manda UTC ya resuelto: interpretar una fecha
  // "local" del lado del servidor es depender de que las dos zonas coincidan.
  expira_at: z.string().datetime({ offset: true }).nullable().optional(),
  sin_cargo: z.boolean().optional(),
  motivo: z.string().max(255).optional()
}))

router.post('/:id/vencimiento', authorize('billing.manage'), validate(vencimientoSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))

  // Una VM importada del host NO puede tener fecha, y se rechaza ACA --- donde
  // la persona esta mirando--- y no salteandola despues en el barrido.
  //
  // El motivo es concreto y caro: `deleteVm` busca el disco en la carpeta del
  // panel, y el de una maquina importada esta donde lo dejo quien la creo. El
  // borrado le destruiria el dominio y despues **fallaria en silencio** al no
  // encontrar el qcow2: media maquina borrada, el disco huerfano, y nadie
  // enterandose. Es exactamente la clase de operacion que no puede correr sola.
  //
  // Y se rechaza en vez de ignorarse porque una fecha que se guarda y no hace
  // nada es peor que un error: quien la puso se queda creyendo que la maquina
  // vence.
  if (req.body.expira_at && !vm.xml_gestionado_por_panel) {
    throw ApiError.conflict(
      'Esta VM se importó del host: el panel no sabe dónde está su disco, así que no puede borrarla al vencer. ' +
      'Ponerle fecha sería prometer un borrado que no va a ocurrir.'
    )
  }

  const patch = { updated_at: db.fn.now() }
  if (req.body.expira_at !== undefined) {
    patch.expira_at = req.body.expira_at ? new Date(req.body.expira_at) : null
  }
  if (req.body.sin_cargo !== undefined) {
    patch.sin_cargo = req.body.sin_cargo
    // El juego entero se limpia al quitarlo: dejar el motivo de un beneficio que
    // ya no esta es dejar una ficha que dice que sigue.
    patch.sin_cargo_por = req.body.sin_cargo ? req.user.id : null
    patch.sin_cargo_desde = req.body.sin_cargo ? db.fn.now() : null
    patch.sin_cargo_motivo = req.body.sin_cargo ? (req.body.motivo || null) : null
  }
  await db('vms').where({ id: vm.id }).update(patch)

  const fresca = await loadVm(vm.id)
  const yaVencida = Boolean(fresca.expira_at && new Date(fresca.expira_at).getTime() <= Date.now())

  // La auditoria va ANTES del borrado y no despues: despues, la fila de `vms`
  // ya no existe y `targetId` apuntaria a la nada. Es el unico registro que
  // queda de por que esa maquina desaparecio.
  await audit.record(req, {
    action: 'vm.vencimiento',
    targetType: 'vm',
    targetId: vm.id,
    details: {
      nombre: vm.name,
      expira_at_antes: vm.expira_at,
      expira_at_despues: fresca.expira_at,
      sin_cargo_antes: Boolean(vm.sin_cargo),
      sin_cargo_despues: Boolean(fresca.sin_cargo),
      motivo: req.body.motivo || null,
      borrada_en_el_acto: yaVencida && !fresca.sin_cargo
    }
  })

  // Una fecha ya pasada borra EN EL ACTO. No se espera al barrido: ese minuto es
  // disco ocupado por una maquina que ya se decidio que no existe mas.
  if (yaVencida && !fresca.sin_cargo) {
    await vencimientoDeVms.borrarPorVencimiento(fresca)
    return ok(res, { id: vm.id, name: vm.name, ya_vencida: true, borrada: true })
  }

  return ok(res, { ...shape(await loadVm(vm.id)), ya_vencida: yaVencida, borrada: false })
}))

/**
 * Reinstala el sistema operativo de la VM, con la MISMA plantilla.
 *
 * Destruye el contenido del disco igual que borrar la VM, pero conserva el
 * nombre y la IP. Por eso pide
 * la misma confirmacion que el borrado -- tipear el nombre-- y ademas la exige
 * EN EL SERVIDOR: la del dialogo no protege de una llamada directa a la API ni
 * de un script que se equivoca de id.
 */
router.post('/:id/reinstall', authorizeAny('vms.reinstall.own', 'vms.reinstall.all'), validate(reinstallSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.reinstall.own', 'vms.reinstall.all')
  assertSinOperacionEnCurso(vm)

  if (req.body.confirm !== vm.name) {
    throw ApiError.badRequest('Para reinstalar hay que confirmar con el nombre exacto de la VM')
  }

  // VM sin plantilla: "reinstalar" es FORMATEAR. No hay imagen a la cual volver,
  // asi que no hay sistema operativo ni contraseña que devolver -- queda el disco
  // vacio y despues se instala desde un ISO. Sale por acá y no por un endpoint
  // aparte porque para quien lo usa es el mismo boton: "dejámela como nueva".
  if (!vm.template_id) {
    if (!vm.xml_gestionado_por_panel) {
      throw ApiError.conflict('El XML de esta VM no lo escribió el panel: no se la puede formatear desde acá')
    }
    const r = await vmProvisioning.formatBlankVm(vm)
    await audit.record(req, {
      action: 'vm.format',
      targetType: 'vm',
      targetId: vm.id,
      details: { name: vm.name, disk_gb: r.disk_gb, mounted_iso: r.mounted_iso }
    })
    return ok(res, { ...shape(await loadVm(vm.id)), formatted: true, booted_from_iso: r.booted_from_iso })
  }

  if (!vm.managed) {
    throw ApiError.conflict('Esta VM no la gestiona el panel: no tiene plantilla ni seed con los que reinstalarla')
  }

  await audit.record(req, {
    action: 'vm.reinstall.start',
    targetType: 'vm',
    targetId: vm.id,
    details: { name: vm.name, template_id: vm.template_id }
  })

  const { initial_password: initialPassword, initial_user: initialUser } =
    await vmProvisioning.reinstallVm(vm, { sshPublicKey: req.body.ssh_public_key || null })

  await audit.record(req, { action: 'vm.reinstall', targetType: 'vm', targetId: vm.id, details: { name: vm.name, template_id: vm.template_id } })

  // La fila DESPUES de reinstalar: `vm` es la de antes, y el correo y la
  // respuesta tienen que llevar la IP y el estado nuevos. Faltaba, y era un
  // `ReferenceError` --- o sea un 500 DESPUES de haber rehecho el disco: la VM
  // quedaba reinstalada de verdad y el usuario veia «error interno».
  const full = await loadVm(vm.id)

  await avisarPorCorreo(vm.owner_user_id, ...mailAltaDeVm(full, { initialUser, initialPassword }))
  return ok(res, {
    ...shape(full),
    initial_password: initialPassword,
    initial_user: initialUser,
    // Iban tambien `obfuscated_ssh_port` y `access_port`, sacados de un
    // `networkEngine.accessForward` que se fue con los puertos publicados: en el
    // ciber no se publica ninguno. La poda se llevo la funcion y dejo los dos
    // campos leyendo una variable que ya no existia.
    reinstalled: true
  })
}))

/* --- Migracion del modelo viejo a NAT compartida --------------------------


/* --- ISO de arranque ------------------------------------------------------ */

const mountIsoSchema = z.object({
  iso_filename: z.string().min(1).max(255),
  restart_now: z.boolean().optional().default(false)
})
const ejectIsoSchema = z.object({
  restart_now: z.boolean().optional().default(false)
})

/**
 * Montar un ISO ya NO exige que el XML sea del panel.
 *
 * Lo exigia, y por eso en una maquina importada del host el boton no aparecia y
 * la operacion daba 409. El razonamiento era correcto pero de mas: son dos cosas
 * distintas pegadas en una.
 *
 *   Cambiar el CONTENIDO de la bandeja   `virsh change-media --live`. No toca el
 *                                        XML. Se puede hacer siempre, y en
 *                                        caliente.
 *   Cambiar el ORDEN DE ARRANQUE         reescribe el XML entero. Eso si le
 *                                        borraria a una VM ajena todo lo que
 *                                        este generador no conoce.
 *
 * Asi que ahora `mountIso` hace la segunda solo cuando el XML es suyo, y la
 * primera siempre. Lo que se pierde en una VM importada es poder arrancar DEL
 * ISO --- que igual se resuelve entrando al menu de arranque del huesped ---, y
 * eso se dice en la respuesta en vez de negar la operacion entera.
 */

router.post('/:id/iso', authorizeAny('vms.media.manage.own', 'vms.media.manage.all'),
  validate(mountIsoSchema), asyncHandler(async (req, res) => {
    const vm = await loadVm(Number(req.params.id))
    assertVmAccess(req.user, vm, 'vms.media.manage.own', 'vms.media.manage.all')
    assertSinOperacionEnCurso(vm)

    const r = await vmProvisioning.mountIso(vm, req.body.iso_filename, { restartNow: req.body.restart_now })

    await audit.record(req, {
      action: 'vm.iso.mount',
      targetType: 'vm',
      targetId: vm.id,
      details: { name: vm.name, iso: req.body.iso_filename, restarted: r.restarted }
    })
    return ok(res, {
      ...shape(await loadVm(vm.id)),
      restarted: r.restarted,
      hot_applied: r.hot_applied,
      // En una VM importada el panel no le fija el orden de arranque: el ISO
      // esta puesto, pero para arrancar DE el hay que entrar al menu de arranque
      // del huesped. Decirlo es la diferencia entre "no anda" y "falta un paso".
      arranque_fijado: Boolean(vm.xml_gestionado_por_panel)
    })
  }))

/**
 * El CD de complementos del huesped: virtio-win, las «guest additions» de KVM.
 *
 * Va aparte de `/iso` y en su propia bandeja: son dos unidades distintas, y ese
 * es el caso normal al instalar Windows --- se arranca del instalador y se le
 * cargan los drivers desde el otro CD, sin el cual el instalador no ve el disco.
 * Tambien se puede montar solo, sin ningun ISO de instalacion, que es lo que uno
 * quiere en una maquina ya andando a la que le faltan el guest agent y el
 * `spice-vdagent`.
 */
router.post('/:id/additions', authorizeAny('vms.media.manage.own', 'vms.media.manage.all'),
  validate(z.object({ activo: z.boolean() })), asyncHandler(async (req, res) => {
    const vm = await loadVm(Number(req.params.id))
    assertVmAccess(req.user, vm, 'vms.media.manage.own', 'vms.media.manage.all')
    assertSinOperacionEnCurso(vm)

    // Esto SI reescribe el XML --- agregar una unidad no es cambiar el contenido
    // de una que ya esta ---, asi que acá la guarda sigue valiendo.
    if (!vm.xml_gestionado_por_panel) {
      throw ApiError.conflict(
        'El XML de esta VM no lo escribió el panel: agregarle una unidad de CD le borraría la configuración hecha a mano. ' +
        'Montá el virtio-win como ISO común, que sí entra en caliente en la bandeja que ya tiene.'
      )
    }

    const r = await vmProvisioning.setAdditions(vm, req.body.activo)
    await audit.record(req, {
      action: req.body.activo ? 'vm.additions.mount' : 'vm.additions.eject',
      targetType: 'vm',
      targetId: vm.id,
      details: { name: vm.name }
    })
    return ok(res, { ...shape(await loadVm(vm.id)), requiere_reinicio: r.requiere_reinicio })
  }))

router.delete('/:id/iso', authorizeAny('vms.media.manage.own', 'vms.media.manage.all'),
  validate(ejectIsoSchema), asyncHandler(async (req, res) => {
    const vm = await loadVm(Number(req.params.id))
    assertVmAccess(req.user, vm, 'vms.media.manage.own', 'vms.media.manage.all')
    assertSinOperacionEnCurso(vm)

    if (!vm.mounted_iso) throw ApiError.conflict('Esta VM no tiene ningún ISO montado')

    const r = await vmProvisioning.ejectIso(vm, { restartNow: req.body.restart_now })

    await audit.record(req, {
      action: 'vm.iso.eject',
      targetType: 'vm',
      targetId: vm.id,
      details: { name: vm.name, restarted: r.restarted }
    })
    return ok(res, { ...shape(await loadVm(vm.id)), restarted: r.restarted, hot_applied: r.hot_applied })
  }))

/**
 * Restablece la contrasena de acceso de la VM.
 *
 * Dos caminos, y el que se usa depende del estado de la VM:
 *
 *   - VM ENCENDIDA con el guest agent vivo -> se aplica y se verifica adentro,
 *     sin reiniciar nada. Es el unico camino en Windows.
 *   - VM APAGADA, y solo en Linux -> el host reescribe `/etc/shadow` en el disco
 *     con libguestfs. Cubre "el agente esta muerto" y "el sistema no arranca".
 *
 * Por que en Windows NO hay camino offline. El unico hook que corre como SYSTEM
 * sin necesidad de iniciar sesion es `SetupComplete.cmd`, y lo dispara el motor
 * de *Setup*: en una VM ya instalada (`ImageState = IMAGE_STATE_COMPLETE`) no se
 * ejecuta nunca mas. Las alternativas -- un servicio one-shot inyectado, el truco
 * de reemplazar `utilman.exe`-- dejarian una puerta trasera permanente en la
 * imagen del cliente, y escribir el hash NT en el SAM no es viable desde
 * Win10 1607 (va cifrado con AES derivado del bootkey). Encender la VM y usar el
 * agente es mas honesto y no deja nada instalado.
 *
 * Es sincrono con presupuesto corto, como `/network/reapply`: con la VM
 * encendida y el agente vivo son segundos, y asi no hace falta ni cola de
 * trabajos ni polling. Lo que NO se hace es encender la VM y esperar a que
 * arranque -- eso pasaria de los 100 s de Cloudflare-- asi que se le pide al
 * usuario que la encienda el.
 */
router.post('/:id/password/reset', authorizeAny('vms.password.reset.own', 'vms.password.reset.all'), validate(passwordResetSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.password.reset.own', 'vms.password.reset.all')
  assertSinOperacionEnCurso(vm)

  if (req.body.confirm !== vm.name) {
    throw ApiError.badRequest('Para restablecer la contrasena hay que confirmar con el nombre exacto de la VM')
  }
  if (!vm.managed) throw ApiError.conflict('Esta VM no la gestiona el panel')

  // Re-autenticacion SOLO cuando el actor no es el dueno. Al dueno no se le pide:
  // con el mismo token puede BORRAR la VM entera, asi que exigirsela para lo
  // estrictamente menos grave es fricción sin beneficio. A un administrador
  // sobre una maquina ajena si, que es una prueba de presencia barata.
  if (vm.owner_user_id !== req.user.id) {
    const actor = await db('users').where({ id: req.user.id }).select('password_hash').first()
    const ok = req.body.current_password && actor?.password_hash &&
      await bcrypt.compare(req.body.current_password, actor.password_hash)
    if (!ok) throw ApiError.badRequest('Para restablecer la contrasena de una VM ajena hay que confirmar la propia')
  }

  const familia = vm.template_os_family || vm.os_family
  const esWindows = familia === 'windows'
  const estado = await libvirtDomain.domainState(vm.name).catch(() => null)
  const usuario = req.body.username || vm.template_default_user || (esWindows ? 'Administrator' : 'cibercp')

  const password = esWindows ? cloudInit.generateWindowsPassword() : cloudInit.generateInitialPassword()

  let resultado
  let modo
  if (estado === 'running') {
    modo = 'online'
    resultado = esWindows
      ? await windowsCredentials.ensureCredentials(vm.name, { adminUser: usuario, password }, { timeoutMs: 45_000 })
      : await linuxCredentials.ensureCredentialsOnline(vm.name, { user: usuario, password }, { timeoutMs: 45_000 })
  } else if (!esWindows) {
    modo = 'offline'
    // El lock NO es opcional en este camino. libguestfs abre el qcow2 para
    // escritura, y un `POST /start` concurrente -- otra pestaña del panel, un
    // script-- arrancaria QEMU sobre el mismo archivo: eso corrompe el
    // filesystem del huesped de verdad, no es una carrera teorica.
    // `assertSinOperacionEnCurso` en las rutas de encendido es la otra mitad.
    await vmProvisioning.beginOp(vm.id, 'provisioning')
    try {
      resultado = await linuxCredentials.ensureCredentialsOffline(
        diskImage.vmDiskPath(vm.name), { user: usuario, password }, { timeoutMs: 60_000 })
    } finally {
      await db('vms').where({ id: vm.id })
        .update({ last_known_state: vm.last_known_state, updated_at: db.fn.now() })
    }
  } else {
    throw ApiError.conflict('En Windows la contrasena solo se puede restablecer con la VM encendida: encendela y volve a intentar')
  }

  await audit.record(req, {
    action: 'vm.password.reset',
    targetType: 'vm',
    targetId: vm.id,
    details: { name: vm.name, modo, username: usuario, status: resultado.status, detail: resultado.detail || null }
  })

  if (resultado.status !== 'aplicada') {
    throw ApiError.badRequest(`No se pudo restablecer la contrasena: ${resultado.detail || resultado.status}`)
  }

  // El aviso va SIEMPRE al dueno, aunque el reset lo haya hecho un administrador:
  // un cambio de credencial que el titular no puede ver es indistinguible de un
  // compromiso. Mismo principio que `password.changed` de la cuenta del panel.
  await avisarPorCorreo(vm.owner_user_id, 'vm.password.reset', (dueño) => ({
    full_name: dueño.full_name,
    vm_name: vm.name,
    vm_user: usuario,
    vm_password: password,
    applied_note: resultado.notes || 'Ya está activa.',
    vm_url: `${config.mail.panelPublicUrl || ''}/vms/${vm.id}`
  }))

  return ok(res, {
    status: resultado.status,
    mode: modo,
    username: usuario,
    password,
    notes: resultado.notes || null
  })
}))


// --- Acciones de estado -------------------------------------------------------

router.post('/:id/start', authorizeAny('vms.power.own', 'vms.power.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.power.own', 'vms.power.all')
  assertSinOperacionEnCurso(vm)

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
  //
  // `xml_gestionado_por_panel` es la compuerta, y es la parte que importa: una
  // VM importada del host --- las personales, las que vienen de antes --- tiene
  // su red armada por fuera, con tuneles y rutas que el panel no conoce.
  // Reconciliarle la IP seria pisarle esa configuracion desde adentro del
  // huesped, con el agente, y dejarla incomunicada al primer encendido desde el
  // panel. Su red se mira, no se toca; si hay que cambiarla, se cambia donde
  // vive de verdad.
  const net = shape(vm).network
  if (net.guest_ip && vm.xml_gestionado_por_panel) {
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
  assertSinOperacionEnCurso(vm)

  const state = await libvirtDomain.domainState(vm.name)
  if (state !== 'running') throw ApiError.conflict('La VM no esta encendida')

  // Sin sistema operativo NO hay a quien pedirle un apagado ordenado: el ACPI lo
  // atiende el sistema, y aca no hay ninguno. Un `shutdown` normal se queda
  // esperando los 30 s completos del timeout para no apagar nada, y despues
  // apaga a la fuerza igual. Se va directo al forzado, que es lo unico que puede
  // pasar, y ademas es inofensivo: no hay filesystem montado que corromper.
  //
  // En cuanto `detect-os` encuentre algo, esta rama deja de aplicar sola y el
  // apagado vuelve a ser ordenado.
  const forzado = sinSistemaOperativo(vm)
  const { stopped } = forzado
    ? await libvirtDomain.destroyDomain(vm.name).then(() => ({ stopped: true }))
    : await libvirtDomain.shutdownDomain(vm.name)
  // Si el apagado se paso del timeout se escribe **lo que libvirt dice ahora**,
  // no el estado que habia antes.
  //
  // Dejar `vm.last_known_state` era escribir a sabiendas algo que se sospecha
  // falso: `shutdownDomain` se rinde a los 30 s (`VIRSH_SHUTDOWN_TIMEOUT_MS`) y
  // Windows tarda mas que eso en un apagado normal, asi que la VM terminaba
  // apagandose un minuto despues y en la base quedaba `running` PARA SIEMPRE
  // -- nada la volvia a mirar--, lo que bloqueaba para siempre editarla o darle
  // una IP publica. El `pending` se mantiene: sigue siendo cierto que el panel
  // no llego a ver el apagado.
  const observado = stopped ? 'shut off' : (await libvirtDomain.domainState(vm.name).catch(() => null))
  await db('vms').where({ id: vm.id }).update({
    last_known_state: observado || vm.last_known_state,
    state_synced_at: db.fn.now(), updated_at: db.fn.now()
  })

  await audit.record(req, { action: 'vm.shutdown', targetType: 'vm', targetId: vm.id, details: { stopped, forzado } })
  return ok(res, { ...shape(await loadVm(vm.id)), pending: !stopped, forced: forzado })
}))

router.post('/:id/poweroff', authorizeAny('vms.power.own', 'vms.power.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.power.own', 'vms.power.all')
  assertSinOperacionEnCurso(vm)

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
  assertSinOperacionEnCurso(vm)

  const state = await libvirtDomain.domainState(vm.name)
  if (state !== 'running') throw ApiError.conflict('La VM no esta encendida')

  // Mismo motivo que el apagado: `reboot` es una peticion ACPI que atiende el
  // sistema operativo, y sin sistema no la atiende nadie -- la VM se queda
  // exactamente como estaba y el boton no hace nada.
  //
  // Y hay una segunda razon, especifica de las VMs vacias: un reset ACPI ocurre
  // dentro del MISMO proceso QEMU, que no relee la configuracion. Justo en estas
  // maquinas lo que se quiere reiniciar es casi siempre para tomar un ISO recien
  // montado, y eso exige un proceso nuevo. El ciclo destroy+start hace las dos
  // cosas a la vez.
  const forzado = sinSistemaOperativo(vm)
  if (forzado) {
    await libvirtDomain.destroyDomain(vm.name)
    await libvirtDomain.startDomain(vm.name)
  } else {
    await libvirtDomain.rebootDomain(vm.name)
  }
  await db('vms').where({ id: vm.id }).update({ state_synced_at: db.fn.now(), updated_at: db.fn.now() })

  await audit.record(req, { action: 'vm.reboot', targetType: 'vm', targetId: vm.id, details: { forzado } })
  return ok(res, { ...shape(await loadVm(vm.id)), forced: forzado })
}))

router.post('/:id/transfer', authorize('vms.transfer'), validate(transferSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  if (req.body.to_user_id === vm.owner_user_id) throw ApiError.badRequest('La VM ya pertenece a ese usuario')

  await vmProvisioning.transferVm(vm, req.body.to_user_id)
  await audit.record(req, { action: 'vm.transfer', targetType: 'vm', targetId: vm.id, details: { from: vm.owner_user_id, to: req.body.to_user_id } })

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

  // La ruta por defecto que el huesped tiene PUESTA. No la informa el agente
  // -- solo da direcciones-- asi que sale de un sondeo aparte, y es el dato que
  // faltaba: una VM sin puerta de enlace se veia igual que una sana, porque esta
  // tabla pintaba lo que dice la base. Con el agente caido no se pregunta.
  const observado = guestIfaces && net.guest_ip && (vm.os_family === 'windows' || vm.os_family === 'linux')
    ? await guestNetwork.estadoDeRed(
      vm.name, vm.os_family,
      { ipAddress: net.guest_ip, gatewayIp: net.guest_gateway },
      { timeoutMs: 20_000 }
    ).catch(() => null)
    : null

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
          //
          // Va `guest_gateway` y no `gateway`: el segundo es el del pool, y una
          // VM NAT con IP publica sale por el de su bridge. Esta tabla mostraba
          // 10.0.0.3 sobre una VM que adentro tiene 172.20.0.1 -- y encima la
          // rama de abajo, la que corre sin agente, ya mostraba el correcto: la
          // misma VM cambiaba de puerta de enlace segun si el agente contestaba.
          gateway: isPrimary ? net.guest_gateway : null,
          // Lo que el huesped tiene DE VERDAD, para poder contrastarlo con lo de
          // arriba. `null` cuando no se pudo averiguar.
          gateway_activo: isPrimary && observado ? observado.gatewayObservado : null,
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
          gateway_activo: null,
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
    gateway: net.guest_gateway,
    mtu: net.mtu,
    dns_servers: config.infra.dnsServers,
    // Tres estados y no dos: `true` la ruta esta puesta, `false` falta -- y ahi
    // el panel ofrece «Reparar red»--, `null` no se pudo comprobar.
    gateway_aplicado: observado ? observado.gateway : null,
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

  // La misma compuerta que en el arranque, y por el mismo motivo: la red de una
  // VM importada la arma otro --- tuneles, rutas, lo que haya --- y este boton
  // la reescribiria desde adentro con lo que dice la base. Se rechaza en el
  // servidor y no solo escondiendo el boton: una llamada directa a la API tiene
  // que fallar igual.
  if (!vm.xml_gestionado_por_panel) {
    throw ApiError.conflict(
      'La red de esta VM no la administra el panel: se importo del host y su configuracion vive afuera. ' +
      'Se muestra, pero no se reescribe.'
    )
  }

  const net = shape(vm).network
  if (!net.guest_ip) throw ApiError.badRequest('La VM no tiene una IP asignada')

  // Antes esto rechazaba todo lo que no fuera Windows, con el motivo "en Linux
  // la red la reconfigura cloud-init". Eso dejo de ser cierto en dos casos, y el
  // segundo es el que importa:
  //
  //  - cloud-init solo escribe la red en el PRIMER arranque (cachea contra el
  //    `instance-id`), asi que a una VM ya creada no le entra por ahi. Para eso
  //    existe `linuxNetwork`, que es el gemelo de `windowsNetwork` y ya corre
  //    solo en cada `POST /:id/start` -- lo unico que faltaba era el boton.
  //  - una VM creada VACIA nunca tuvo cloud-init: nadie le va a configurar la
  //    red si no es por aca.
  //
  // Lo que si hace falta es saber QUE sistema tiene, porque el script que se
  // manda es distinto: PowerShell en Windows, `ip` + netplan/nmcli en Linux.
  if (vm.os_family !== 'windows' && vm.os_family !== 'linux') {
    throw ApiError.badRequest(
      'Todavía no se sabe qué sistema operativo tiene esta VM, y la red se configura distinto en cada uno. ' +
      'Usá «Detectar sistema operativo» primero.'
    )
  }

  // Plazo corto: es una accion interactiva, la VM ya deberia estar arrancada.
  const result = await guestNetwork.ensureNetwork(vm.name, vm.os_family, {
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
/**
 * ------------------------------------------------------------------------
 * Armado de plantillas
 * ------------------------------------------------------------------------
 *
 * Tres endpoints que van juntos y en este orden: preparar la VM, tipear el
 * comando adentro, y publicarla. El porque de cada uno esta en
 * `services/templateKit.js` y `services/templatePublish.js`.
 *
 * Los tres piden `templates.write` -- el permiso que ya existe y que un
 * Administrador ya tiene-- y no un permiso nuevo: uno nuevo obligaria a
 * re-correr el seed de permisos en produccion.
 */

router.post('/:id/prepare-template', authorize('templates.write'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertSinOperacionEnCurso(vm)
  // La guarda del XML NO va aca sino adentro de `prepareForTemplate`, que es
  // donde se reconstruye el dominio. Aca habia una llamada a una funcion que la
  // poda habia borrado, y era el 500 que veia quien apretaba «Preparar para
  // plantilla».

  const rol = await templatePublish.rolDelDueno(vm.owner_user_id)
  if (!['admin', 'superadmin'].includes(rol)) {
    throw ApiError.badRequest('Solo se preparan como plantilla las VMs de cuentas administradoras')
  }

  const r = await vmProvisioning.prepareForTemplate(vm)

  await audit.record(req, {
    action: 'template.prepare',
    targetType: 'vm',
    targetId: vm.id,
    details: { name: vm.name, os_family: r.os_family, kit_iso_path: r.kit_iso_path }
  })
  return ok(res, r)
}))

/**
 * Tipea adentro de la VM por `send-key`.
 *
 * Pide `console.*` y no `templates.write`: es exactamente el mismo poder que ya
 * tiene quien puede abrir la consola grafica -- de hecho es MENOS, porque solo manda
 * pulsaciones-- y atarlo a otro permiso haria que alguien con consola no pudiera
 * hacer por un boton lo que puede hacer tecleando.
 */
router.post('/:id/type', authorizeAny('console.own', 'console.all'), validate(typeSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'console.own', 'console.all')

  const estado = await libvirtDomain.domainState(vm.name).catch(() => null)
  if (estado !== 'running') {
    throw ApiError.conflict('La VM tiene que estar encendida para poder tipearle algo')
  }

  const r = req.body.key
    ? await vmTyping.tecla(vm.name, req.body.key)
    : await vmTyping.tipear(vm.name, req.body.text)
  return ok(res, r)
}))

router.get('/:id/publish-template/preview', authorize('templates.write'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  return ok(res, await templatePublish.preflight(vm))
}))

router.post('/:id/publish-template', authorize('templates.write'), validate(publishTemplateSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  const body = req.body

  // El preflight se vuelve a correr del lado del servidor. El del formulario es
  // informativo y pudo mirarse hace diez minutos: entre medio la VM pudo
  // encenderse, o alguien pudo lanzar otra publicacion.
  const veredicto = await templatePublish.preflight(vm)
  if (veredicto.problemas.length) {
    throw ApiError.conflict(veredicto.problemas[0], { problemas: veredicto.problemas })
  }

  if (body.replace_template_id) {
    const destino = await db('os_templates').where({ id: body.replace_template_id }).first()
    if (!destino) throw ApiError.badRequest(`No existe la plantilla ${body.replace_template_id}`)
  }

  // El kit deja de tener sentido en cuanto la imagen se publica, y dejarlo
  // puesto se copiaria a la plantilla como un cdrom que apunta a un archivo que
  // se va a borrar.
  await vmProvisioning.clearTemplateKit(vm)

  // El lock se toma ANTES de responder: desde aca hasta que `publish` termine,
  // nadie puede encender la VM ni cambiarle el disco por debajo.
  await vmProvisioning.beginOp(vm.id, 'provisioning')

  const [buildId] = await db('template_builds').insert({
    kind: 'publicacion',
    vm_id: vm.id,
    created_by: req.user.id,
    state: 'preparando',
    detail: 'Empezando',
    params: JSON.stringify(body)
  })

  await audit.record(req, {
    action: 'template.publish',
    targetType: 'vm',
    targetId: vm.id,
    details: { name: vm.name, template_name: body.name, build_id: buildId, replace_template_id: body.replace_template_id || null }
  })

  // Sin `await`: el request contesta ya y el trabajo sigue solo. `publish` no
  // lanza -- todo fallo termina escrito en la fila--, asi que no hay rechazo
  // suelto que atrapar; el `.catch` cubre lo impensado.
  templatePublish.publish(vm, body, buildId).catch((err) =>
    console.error(`[plantilla] publicación ${buildId}: fallo inesperado -- ${err.message}`))

  return accepted(res, await db('template_builds').where({ id: buildId }).first())
}))

router.post('/:id/detect-os', authorizeAny('vms.read.own', 'vms.read.all'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertVmAccess(req.user, vm, 'vms.read.own', 'vms.read.all')

  const result = await osDetect.detectAndPersist(vm, vm.template_os_family || null)

  return ok(res, { ...result, vm: shape(await loadVm(vm.id)) })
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


module.exports = router
