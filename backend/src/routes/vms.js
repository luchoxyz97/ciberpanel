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
const billing = require('../services/billing')
const cloudInit = require('../services/cloudInit')
const vpnEligibility = require('../services/vpnEligibility')
const trialAccounts = require('../services/trialAccounts')
const networkSettings = require('../services/networkSettings')
const wgEngine = require('../services/wgEngine')
const mailer = require('../services/mailer')
const mailQueue = require('../services/mailQueue')
const audit = require('../middleware/audit')
const { authenticate, authorize, authorizeAny, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, accepted, noContent, asyncHandler, pagination, pageMeta } = require('../utils/http')
const { paginationSchema, nonEmptyPatch } = require('../utils/schemas')

const router = express.Router()

/**
 * Las DOS direcciones con las que se llega a una VM, ya resueltas.
 *
 * Existen dos porque son dos preguntas distintas y hasta el 2026-08-13 el panel
 * contestaba una sola:
 *
 *   - `desdeLaRed`: donde atiende de verdad. En proveedor, la publica de la VM;
 *     en laboratorio, su direccion de la LAN si tiene una del pool, y si no la
 *     del servidor, que comparte con las demas.
 *   - `desdeInternet`: lo que se le dice a alguien que NO esta en la casa. Es
 *     `public_hostname` -- un dominio o un DDNS-- y solo existe en laboratorio.
 *
 * Cuando hay una sola, `desdeInternet` la repite y `desdeLaRed` vuelve `null`:
 * asi la pantalla muestra un dato sin etiquetas en vez de dos iguales.
 *
 * Por que hacen falta las dos: desde la casa el nombre publico puede no
 * funcionar -- el router tipico no hace NAT loopback-- y desde afuera la
 * direccion de la LAN no funciona nunca. Mostrar una sola obliga a la mitad de
 * la gente a adivinar.
 */
function direccionesDeAcceso (perfil, ipPropia) {
  const desdeLaRed = perfil.laboratorio ? (ipPropia || perfil.publishAddress) : ipPropia
  const nombre = perfil.laboratorio ? perfil.publicHostname : null
  return {
    desdeInternet: nombre || desdeLaRed || null,
    // `null` cuando no aporta nada nuevo: sin nombre publico las dos serian la
    // misma cadena, y repetirla se lee como si fueran dos caminos distintos.
    desdeLaRed: nombre ? (desdeLaRed || null) : null
  }
}

/**
 * Arma el aviso de alta: elige la plantilla segun el modo de red y le pasa los
 * accesos que de verdad quedaron habilitados.
 *
 * Devuelve `[templateKey, armarVariables]` para desestructurar en
 * `avisarPorCorreo`.
 *
 * Dos cosas que estaban mal en el correo anterior y que se arreglan aca:
 *
 *   - `vm_port` salia `—` en TODA VM sin IP publica, porque
 *     `provisionDefaultPorts` devuelve `null` cuando no hay publica (no publica
 *     ningun puerto a internet, que es el modelo). El comentario de esta misma
 *     ruta afirmaba lo contrario -- "en NAT es el 22/3389 real"--, pero el codigo
 *     no lo hacia. El puerto interno se calcula con `puertoDeAcceso`.
 *   - `vm_ip` mandaba la `172.20.0.x` sin aclarar que no se alcanza desde
 *     internet. Ahora la privada y la publica van en campos separados, y cada
 *     plantilla explica que se puede hacer con cada una.
 */
function mailAltaDeVm (vm, { initialUser, initialPassword, accessPort, sshPort, perfil }) {
  // `shape()` y no la fila cruda de `loadVm`: es quien arma `network`, con la
  // precedencia correcta de `guest_ip` (la privada, la que va adentro del
  // huesped). Leer `full.network` de la fila cruda da `undefined` -- ahi las
  // columnas estan al ras-- y con optional chaining eso no explota: se degrada
  // en silencio a "sin IP publica" y a una direccion en blanco. Que es
  // exactamente lo que hacia el correo anterior.
  const { network: net, os_family: osFamily, name, id } = shape(vm)
  const tienePublica = Boolean(net.ip_address)
  const puertoInterno = networkEngine.puertoDeAcceso(osFamily === 'windows' ? 'windows' : 'linux')

  const comunes = (dueño) => ({
    full_name: dueño.full_name,
    vm_name: name,
    vm_user: initialUser || 'root',
    vm_password: initialPassword || '',
    vm_private_ip: net.guest_ip || '—',
    vm_private_port: String(puertoInterno),
    vm_url: `${config.mail.panelPublicUrl || ''}/vms/${id}`
  })

  // En un panel sobre red privada no aplica ninguna de las dos plantillas de
  // siempre: la publica promete internet y la privada afirma que no se llega
  // desde afuera y ofrece agregar una IP publica que este panel no tiene. La
  // tercera dice lo que de verdad pasa -- se entra por la direccion del
  // servidor, en el puerto sorteado de esta maquina.
  if (perfil && perfil.laboratorio) {
    // La que se anuncia, que con un nombre publico cargado es ese nombre: el
    // correo lo lee alguien que casi seguro no esta en la casa.
    const { desdeInternet } = direccionesDeAcceso(perfil, net.ip_address)
    if (!desdeInternet || !(sshPort || accessPort)) return ['vm.created.private', comunes]
    return ['vm.created.homelab', (dueño) => ({
      ...comunes(dueño),
      vm_host_ip: desdeInternet,
      vm_host_port: String(sshPort || accessPort)
    })]
  }

  if (!tienePublica) return ['vm.created.private', comunes]

  return ['vm.created.public', (dueño) => ({
    ...comunes(dueño),
    // El mismo respaldo que `vm_private_ip`, y no por simetria decorativa: la
    // asimetria es lo que dejo pasar el bug anterior. `escapeHtml(null)` no
    // explota -- devuelve vacio-- asi que una direccion faltante se convertia en
    // un hueco en el cuerpo del correo en vez de en un error visible.
    vm_public_ip: net.ip_address || '—',
    vm_public_port: String(sshPort || accessPort || puertoInterno)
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

// O un plan del catalogo, o los tres recursos a mano. Con plan, los recursos
// salen de el y lo que se manda aparte se ignora: dos fuentes para el mismo
// dato es como se termina cobrando un tamano y entregando otro.
const createSchema = z.object({
  name: nameSchema,
  template_id: z.number().int().optional(),
  // VM sin sistema operativo, para instalar a mano desde un ISO. Requiere
  // `plans.manage` (ver el handler). Es explicito y no se deduce de que falte
  // `template_id`: un campo olvidado en el request crearia una VM vacia sin que
  // nadie lo pidiera, y el usuario se enteraria al ver una maquina que no arranca.
  blank: z.boolean().optional().default(false),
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
  billing_exempt: z.boolean().optional(),
  // La excepcion del superadministrador a la regla de cuentas de prueba: "se
  // que el dueño es trial, dale la IP igual". Va en el body y no se deduce del
  // permiso porque un permiso no es un acto -- ver el encabezado de
  // `trialAccounts.assertPuedeTomarIpPublica`--. Sin el campo, el pedido
  // recorre exactamente el mismo camino que hoy.
  override_trial_ip: z.boolean().optional(),
  // Opcional a proposito: "quien y cuando" ya lo contesta la fila de auditoria
  // sola, y un campo obligatorio de texto libre se llena con basura. Es el
  // lugar natural para el numero de ticket.
  override_reason: z.string().max(255).optional()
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
  (v) => v.plan_id || (v.vcpus && v.memory_mb && v.disk_gb),
  { message: 'Indicá un plan (plan_id) o los tres recursos (vcpus, memory_mb, disk_gb)' }
).refine(
  (v) => !(v.public_ip !== undefined && v.network_bridge_id !== undefined),
  {
    message: 'Indicá "public_ip" o "network_bridge_id", no los dos: son dos formas de decidir lo mismo y no hay una regla razonable para desempatarlas',
    path: ['public_ip']
  }
).refine(
  // La excepcion solo existe atada a un pedido de IP publica. Un request que
  // solo la lleva no tiene nada que exceptuar, y aceptarlo dejaria una
  // confirmacion suelta que alguien manda mañana "por las dudas".
  (v) => !v.override_trial_ip || v.public_ip === true || v.ip_pool_id !== undefined || v.network_bridge_id !== undefined,
  {
    message: '"override_trial_ip" es la excepción para entregar una IP pública: mandalo junto con el pedido de la IP, no solo',
    path: ['override_trial_ip']
  }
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
  name: nameSchema.optional(),
  // Ver el mismo par de campos en `createSchema`.
  override_trial_ip: z.boolean().optional(),
  override_reason: z.string().max(255).optional()
}))

  .refine(
    // Igual que en el alta, y ademas tapa un agujero de `nonEmptyPatch`: un
    // PATCH de solo `{override_trial_ip: true}` es "no vacio" pero no cambia
    // nada.
    (v) => !v.override_trial_ip || v.public_ip === true,
    {
      message: '"override_trial_ip" es la excepción para entregar una IP pública: mandalo junto con "public_ip": true',
      path: ['override_trial_ip']
    }
  )
  .refine(
    // Un plan trae sus propios recursos; mandar ademas los sueltos deja dos
    // fuentes para el mismo dato, que es como se termina cobrando un tamaño y
    // entregando otro.
    (v) => !(v.plan_id && (v.vcpus !== undefined || v.memory_mb !== undefined || v.disk_gb !== undefined)),
    { message: 'Elegí un plan o poné los recursos a mano, no las dos cosas', path: ['plan_id'] }
  )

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
const suspendSchema = z.object({ reason: z.string().max(255).optional() })
const reassignIpSchema = z.object({ ip_pool_id: z.number().int().min(1) })

const openPortSchema = z.object({
  public_port: z.number().int().min(1).max(65535).optional(),
  private_port: z.number().int().min(1).max(65535),
  protocol: z.enum(['tcp', 'udp']).default('tcp'),
  label: z.string().max(64).optional()
})

const egressSchema = z.object({ enabled: z.boolean() })
/**
 * `console` es la consola grafica y `serial` la de texto. Los nombres internos
 * dejan de nombrar protocolos a proposito: el valor anterior era `ssh` para algo
 * que NO es SSH -- es la consola serie de libvirt -- y esa mentira sobrevivio
 * meses porque estaba escrita en el contrato.
 */
const consoleTicketSchema = z.object({ kind: z.enum(['console', 'serial']) })

const VM_COLUMNS = [
  'vms.id', 'vms.libvirt_uuid', 'vms.name', 'vms.owner_user_id', 'vms.template_id',
  'vms.os_family', 'vms.os_name', 'vms.remote_port', 'vms.os_detected_at',
  // Lo que se detecto y por que canal. `os_detected_source` es lo que permite
  // que la ficha diga «esto lo lei del disco» en vez de afirmar de mas.
  'vms.os_variant', 'vms.windows_branch', 'vms.os_detected_source',
  'vms.windows_credentials_status', 'vms.windows_credentials_detail', 'vms.windows_credentials_at',
  'vms.vcpus', 'vms.memory_mb', 'vms.disk_gb', 'vms.ip_pool_id', 'vms.mac_address',
  'vms.bridge', 'vms.network_bridge_id', 'vms.private_ip', 'vms.internet_egress',
  'vms.admin_suspended', 'vms.suspend_reason', 'vms.spice_port',
  // El ISO montado y quien manda sobre el XML. Los dos los necesita la ficha:
  // el primero decide si el boton dice «Montar» o «Expulsar», y el segundo si
  // ese boton se muestra -- una VM adoptada del host no se puede tocar por aca.
  'vms.mounted_iso', 'vms.kit_iso_path', 'vms.xml_gestionado_por_panel',
  'vms.managed', 'vms.last_known_state', 'vms.state_synced_at', 'vms.created_at', 'vms.updated_at',
  'vms.plan_id', 'vms.hourly_rate', 'vms.billing_exempt',
  // La marca de procedencia y su fecha de vencimiento. Las dos las necesita el
  // panel para avisar: la marca desde el dia uno --"esta maquina se borra si te
  // quedas sin saldo"-- y la fecha recien cuando ya esta puesta, que es cuando el
  // aviso deja de ser informativo y pasa a ser urgente.
  'vms.created_by_trial', 'vms.trial_delete_after',
  'users.email as owner_email', 'ip_pool.ip_address', 'ip_pool.prefix_len', 'ip_pool.gateway', 'ip_pool.mtu',
  'os_templates.name as template_name', 'os_templates.os_family as template_os_family',
  // El usuario administrativo sale de la PLANTILLA (`ubuntu`, `debian`,
  // `almalinux`, `Administrator`), no de una constante: lo necesita el reseteo de
  // contrasena para saber a quien cambiarsela.
  'os_templates.default_user as template_default_user',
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
    template_default_user: templateDefaultUser,
    network_bridge_id: bridgeId, bridge_name: bridgeName, bridge_mode: bridgeMode,
    bridge_mtu: bridgeMtu, bridge_gateway: bridgeGateway,
    private_ip: privateIp,
    plan_id: planId, plan_name: planName, hourly_rate: hourlyRate, billing_exempt: billingExempt,
    windows_credentials_status: credStatus,
    windows_credentials_detail: credDetail,
    windows_credentials_at: credAt,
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
  // La regla vive en `guestNetwork`: la comparten el alta, la reinstalacion y la
  // barra de progreso, y tres copias de la misma precedencia es una que se
  // olvida de un caso y configura la VM con la puerta de enlace del otro modo.
  const guestGateway = guestNetwork.gatewayDelHuesped({ privateIp, gateway, bridgeGateway })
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
    // MySQL devuelve 0/1: sin esto, un `=== true` del lado del panel daria falso
    // y el boton de ISO no aparecería nunca.
    xml_gestionado_por_panel: Boolean(rest.xml_gestionado_por_panel),
    internet_egress: Boolean(rest.internet_egress),
    created_by_trial: Boolean(rest.created_by_trial),
    owner: { id: ownerId, email: ownerEmail },
    // Solo cuando hay algo que decir: en Linux, y en las VMs anteriores a la
    // columna, va null y la UI no muestra nada.
    credentials: credStatus ? { status: credStatus, detail: credDetail || null, at: credAt || null } : null,
    template: templateId ? { id: templateId, name: templateName, os_family: templateOsFamily, default_user: templateDefaultUser || null } : null,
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

/**
 * Deja constancia de que un superadministrador le entrego una IP publica a la
 * VM de una CUENTA DE PRUEBA, saltando la regla a proposito.
 *
 * Va en una accion propia y no dentro del `details` de `vm.create` / `vm.edit`
 * -- donde el campo igual aparece-- porque `GET /audit` filtra por `action`,
 * `target` y actor, y no busca adentro del JSON: sin fila propia, la pregunta
 * "a quien se le hizo una excepcion y quien la hizo" solo se contesta leyendo a
 * mano todas las ediciones de la historia.
 *
 * Se llama SOLO cuando la excepcion se uso de verdad -- lo decide
 * `trialAccounts.assertPuedeTomarIpPublica`, no este archivo--: un flag mandado
 * de mas sobre una cuenta que ya pago no tiene que ensuciar la bitacora.
 *
 * La direccion se guarda literal ademas del id: la fila de `ip_pool` se
 * reasigna, y en dos años un `ip_pool_id` no dice nada.
 */
async function auditarExcepcionTrialIp (req, vm, { via, motivo }) {
  await audit.record(req, {
    action: 'network.public_ip.trial_override',
    targetType: 'vm',
    targetId: vm.id,
    details: {
      vm_name: vm.name,
      owner_user_id: vm.owner_user_id,
      owner_email: vm.owner_email || null,
      ip_pool_id: vm.ip_pool_id || null,
      ip_address: vm.ip_address || null,
      via,
      motivo: motivo || null
    }
  })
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

  // Exceptuar la regla de cuentas de prueba es atribucion exclusiva del
  // superadministrador (`network.public_ip.manage`, el mismo permiso con el que
  // se enciende y se apaga la oferta de direcciones). Se rebota aca aunque el
  // dueño no sea trial: es una atribucion, no una condicion. Quien decide si la
  // excepcion hacia FALTA es `createVm`, que es el unico que sabe si el dueño es
  // de prueba.
  const puedeExceptuarTrialIp = hasPermission(req.user, 'network.public_ip.manage')
  if (body.override_trial_ip && !puedeExceptuarTrialIp) {
    throw ApiError.forbidden('Hacer una excepción a la regla de cuentas de prueba para entregar una IP pública dedicada es atribución exclusiva de un superadministrador')
  }

  // Pedir una IP concreta del pool y a la vez "sin IP publica" es una
  // contradiccion, no un default que haya que resolver en silencio.
  if (body.ip_pool_id && body.public_ip === false) {
    throw ApiError.badRequest('Pediste una IP del pool y a la vez "sin IP pública": elegí una de las dos')
  }

  // Notar que pedir `public_ip: true` NO requiere permiso: no es una atribucion,
  // es una compra. Lo que la limita son TRES cosas, y ninguna se comprueba aca:
  // el saldo (`assertCanAfford` ya calcula la tarifa con la IP incluida), que
  // queden IPs libres en el pool, y que la cuenta que va a recibir la VM no sea
  // trial (`trialAccounts.assertPuedeTomarIpPublica`).
  //
  // Las tres viven en `vmProvisioning.createVm`, dentro de la transaccion y
  // colgadas de `quierePublica`, que es el unico punto por el que pasan las tres
  // formas de pedir una publica: `public_ip`, `ip_pool_id` y el bridge legacy.
  // Repetir cualquiera de ellas aca seria una segunda copia de la regla que se
  // desincroniza, y ademas una que se saltea entrando por otra puerta.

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

  // Una VM vacia se entrega apagada, sin sistema operativo, sin credenciales y
  // sin puerto de acceso: no es un producto que un usuario pueda usar solo, es
  // una herramienta para instalar a mano. Mismo permiso que salirse del
  // catalogo, por el mismo criterio -- decidir que maquina se arma es decidir
  // que se factura -- y ademas evita el ticket de soporte previsible: "cree una
  // VM y no arranca".
  if (body.blank && !hasPermission(req.user, 'plans.manage')) {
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
    obfuscated_ssh_port: sshPort,
    access_port: accessPort,
    trial_ip_override: excepcionTrialIp
  } = await vmProvisioning.createVm({ ownerId, body, puedeExceptuar: puedeExceptuarTrialIp })

  await audit.record(req, { action: 'vm.create', targetType: 'vm', targetId: row.id, details: { name: body.name, template_id: body.template_id, owner_user_id: ownerId } })

  const full = await loadVm(row.id)

  // Despues del alta y en el mismo request: comparte actor e IP de origen, y el
  // orden por id deja las dos filas contiguas y en el orden causal.
  if (excepcionTrialIp) await auditarExcepcionTrialIp(req, full, { via: 'create', motivo: body.override_reason })

  // Aviso al dueño, CON la contraseña y con los accesos que le quedaron
  // habilitados. Ver el encabezado de `vm.created.*` en config/emailTemplates.js
  // sobre por que ahora la contraseña viaja en el cuerpo y cual es el costo.
  await avisarPorCorreo(ownerId, ...mailAltaDeVm(full, {
    initialUser, initialPassword, accessPort, sshPort,
    perfil: await networkSettings.getPerfilDeRed()
  }))
  return created(res, {
    ...shape(full),
    initial_password: initialPassword,
    initial_user: initialUser,
    provisioning_notes: notes,
    // Los dos son el PUERTO PUBLICADO A INTERNET, y por eso van en `null` cuando
    // la VM no tiene IP publica: sin publica no se publica ningun puerto, que es
    // el modelo y no un olvido.
    //
    // El comentario anterior afirmaba que `access_port` traia "el 22/3389 real"
    // en modo NAT. No era cierto -- `provisionDefaultPorts` devuelve `null`-- y
    // esa mentira se colaba al correo del alta, que mostraba el puerto como "—".
    // El puerto interno se calcula con `networkEngine.puertoDeAcceso`; ver
    // `mailAltaDeVm`.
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

  // Ver el mismo control en `POST /vms`: la atribucion se comprueba aca, y si la
  // excepcion hacia falta lo decide `editVm` preguntando por el dueño.
  const puedeExceptuarTrialIp = hasPermission(req.user, 'network.public_ip.manage')
  if (req.body.override_trial_ip && !puedeExceptuarTrialIp) {
    throw ApiError.forbidden('Hacer una excepción a la regla de cuentas de prueba para entregar una IP pública dedicada es atribución exclusiva de un superadministrador')
  }

  const resultado = await vmProvisioning.editVm(vm, req.body, { puedeExceptuar: puedeExceptuarTrialIp })
  await audit.record(req, { action: 'vm.edit', targetType: 'vm', targetId: vm.id, details: req.body })

  const actualizada = await loadVm(vm.id)
  if (resultado.trial_ip_override) {
    await auditarExcepcionTrialIp(req, actualizada, { via: 'edit', motivo: req.body.override_reason })
  }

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
  // Declarados juntos porque el mismo motivo puede caer en una lista o en la
  // otra segun quien mire: ver la excepcion de cuentas de prueba mas abajo.
  const avisos = []

  if (patch.plan_id) {
    plan = await db('plans').where({ id: patch.plan_id, enabled: true }).first()
    if (!plan) throw ApiError.notFound(`No existe el plan ${patch.plan_id} (o esta deshabilitado)`)
    if (plan.disk_gb < vm.disk_gb) {
      problemas.push(`El plan "${plan.name}" da ${plan.disk_gb} GB y la VM ya tiene ${vm.disk_gb} GB: el disco no se puede achicar.`)
    }
    // Va como PROBLEMA y no como excepcion, a diferencia del plan inexistente de
    // arriba: el diálogo tiene que poder explicarlo en su lista junto al resto, y
    // un 404 lo dejaria sin nada que mostrar. La que decide igual es
    // `resolveEditSizing`, y pregunta por el dueño como acá.
    if (!plan.trial_allowed && await trialAccounts.esTrial(vm.owner_user_id)) {
      problemas.push(`El plan "${plan.name}" no está disponible para cuentas de prueba: se habilita con la primera compra de créditos.`)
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

  // Forma estable, siempre presente: el dialogo pregunta por estos dos booleanos
  // en vez de buscar una frase adentro de `avisos`, que es una cadena en español
  // y no un contrato.
  const excepcionTrialIp = {
    necesaria: false,
    // Se calcula para QUIEN MIRA -- es una atribucion suya-- a diferencia de
    // `necesaria`, que es del DUEÑO de la VM.
    disponible: hasPermission(req.user, 'network.public_ip.manage')
  }

  if (quierePublica && !teniaPublica) {
    // Los dos motivos por los que ganar una publica puede fallar, y el preview
    // los muestra JUNTOS: el diálogo lista todo lo que hay que resolver de una
    // vez, en vez de hacer descubrir el segundo problema recien despues de
    // arreglar el primero.
    //
    // Es un aviso y no la comprobacion: la que decide es
    // `vmProvisioning.editVm`, que corre con la VM ya bloqueada. Aca se pregunta
    // por el DUEÑO de la VM y no por quien mira, que es lo mismo que hace el
    // apply -- si un administrador previsualiza el resize de una VM ajena, lo que
    // importa es si el dueño puede tenerla.
    // Primero el del panel, por el mismo orden que en `editVm`: si la oferta
    // está apagada, los otros dos motivos son ruido -- no hay IP para nadie,
    // pague quien pague y queden las que queden.
    // El modo le gana al interruptor y dice otra cosa: con la oferta apagada la
    // dirección puede volver, y en un panel sobre red privada no hay ninguna que
    // esperar. Es el mismo orden y el mismo criterio que
    // `networkSettings.assertPuedeOfrecerIpPublica`, que es quien decide de
    // verdad; esto solo lo anticipa en el diálogo.
    const perfilRed = await networkSettings.getPerfilDeRed()
    if (perfilRed.laboratorio) {
      problemas.push('Este panel funciona sobre una red privada: no reparte IP públicas.')
    } else if (!perfilRed.ofrecePublicas) {
      problemas.push('El panel no está entregando IP públicas dedicadas por el momento (lo decide un superadministrador).')
    }
    // Un superadministrador puede otorgarla igual (ver `trialAccounts`), asi que
    // para el esto es un AVISO y no un impedimento: si siguiera en `problemas`,
    // `aplicable` quedaria en false y el boton Aplicar del dialogo estaria
    // muerto para la unica persona que puede destrabarlo. Para todos los demas
    // no cambia nada.
    //
    // Y el texto tambien cambia: el del cliente habla de comprar creditos, y a
    // un administrador eso lo manda a resolver una falta de saldo que no existe.
    excepcionTrialIp.necesaria = await trialAccounts.esTrial(vm.owner_user_id)
    if (excepcionTrialIp.necesaria) {
      if (excepcionTrialIp.disponible) {
        avisos.push(
          'El dueño de esta VM es una cuenta de prueba. Aplicar el cambio va a ser una excepción tuya a esa regla: ' +
          'la cuenta sigue siendo de prueba y la máquina conserva su marca de origen, así que si el plazo vence y se ' +
          'borra, la IP vuelve al pool. Queda registrado a tu nombre en la bitácora.'
        )
      } else {
        problemas.push('Las IP públicas dedicadas se habilitan con la primera compra de créditos, o a pedido por soporte.')
      }
    }
    const [{ libres }] = await db('ip_pool').where({ status: 'free' }).count({ libres: 'id' })
    if (Number(libres) === 0) problemas.push('No hay IPs públicas libres en el pool.')
  }
  // A libvirt y no a la base: `last_known_state` es un cache que solo escribian
  // las acciones del panel, asi que una VM apagada desde adentro del huesped
  // -- o con un apagado que se paso del timeout de 30 s, que con Windows es lo
  // normal-- quedaba figurando encendida para siempre y este aviso no se podia
  // sacar de encima nunca. Ver `services/vmState.js`.
  if ((await vmState.estadoReal(vm)) !== 'shut off') problemas.push('La VM tiene que estar apagada para aplicar el cambio.')

  // Un cambio de red se escribe en frio, y la configuracion de ADENTRO del
  // huesped se aplica al encender, por el guest agent. Si el agente no esta, la
  // VM va a arrancar con la red vieja y sin salida, y el panel no va a poder
  // arreglarla: solo queda entrar por la consola del panel y configurarla a mano.
  //
  // Es un aviso, no un impedimento: puede ser exactamente lo que el usuario
  // quiere hacer, y bloquearlo lo dejaria sin forma de mover una VM cuyo agente
  // se rompio. Pero tiene que saberlo ANTES, no descubrirlo con la VM aislada.
  if (quierePublica !== teniaPublica) {
    const agente = await guestAgent.isResponsive(vm.name).catch(() => false)
    if (!agente) {
      avisos.push(
        'El agente invitado no responde. La red de adentro de la VM se aplica al encender y necesita ese agente: ' +
        'si no vuelve, la VM va a arrancar con la configuración vieja y sin salida, y vas a tener que arreglarla ' +
        'a mano desde la consola del panel.'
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
    excepcion_trial_ip: excepcionTrialIp,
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
    // Solo la horaria. Aca vivia ademas el par `*_por_mes`, con el 730 escrito a
    // mano -- el unico sitio del backend fuera de la constante --, y ahora la
    // unidad la elige `billing_settings.price_unit`: la convierte la pantalla,
    // que es la que sabe en que unidad esta mostrando todo lo demas.
    tarifa: {
      antes_por_hora: Number(vm.hourly_rate),
      despues_por_hora: nextRate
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

/**
 * Reinstala el sistema operativo de la VM, con la MISMA plantilla.
 *
 * Destruye el contenido del disco igual que borrar la VM, pero conserva el
 * nombre, la IP, los puertos publicados, el plan y la facturacion. Por eso pide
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
  if (vm.admin_suspended) {
    throw ApiError.conflict('La VM esta suspendida administrativamente: no se puede reinstalar')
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

  const full = await loadVm(vm.id)
  // La familia sale de la PLANTILLA y no de `vms.os_family`: la reinstalacion
  // resetea la deteccion, y el forward se creo en su momento con la familia de
  // la plantilla. Con la equivocada, `accessForward` busca el 22 donde hay un
  // 3389 y devuelve null: el correo saldria sin el puerto publicado.
  const familia = full.template?.os_family || vm.os_family
  const acceso = await networkEngine.accessForward(vm.id, familia).catch(() => null)

  await avisarPorCorreo(vm.owner_user_id, ...mailAltaDeVm(full, {
    initialUser,
    initialPassword,
    accessPort: acceso ? acceso.public_port : null,
    sshPort: acceso ? acceso.public_port : null,
    perfil: await networkSettings.getPerfilDeRed()
  }))

  return ok(res, {
    ...shape(full),
    initial_password: initialPassword,
    initial_user: initialUser,
    obfuscated_ssh_port: acceso ? acceso.public_port : null,
    access_port: acceso ? acceso.public_port : null,
    reinstalled: true
  })
}))

/* --- Migracion del modelo viejo a NAT compartida --------------------------
 *
 * Permiso de superadmin (`network.public_ip.manage`) y no `vms.update.*`: le
 * cambia la direccion al cliente y le deja la VM sin red hasta que alguien
 * entre por consola a reconfigurarla. No es editar una VM, es una operacion de
 * infraestructura sobre una VM.
 */

router.get('/:id/migrate-to-nat/preview', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  return ok(res, await vmProvisioning.previewMigracionLegacy(vm))
}))

router.post('/:id/migrate-to-nat', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertSinOperacionEnCurso(vm)

  const r = await vmProvisioning.migrarLegacyANat(vm)

  await audit.record(req, {
    action: 'vm.migrate_to_nat',
    targetType: 'vm',
    targetId: vm.id,
    details: { name: vm.name, freed_ip: r.freed_ip, private_ip: r.private_ip, bridge: r.bridge }
  })

  return ok(res, {
    ...shape(await loadVm(vm.id)),
    migration: r,
    // Lo que falta hacer a mano, con el dato concreto adentro: sin esto, el
    // operador queda con una VM que no levanta y sin saber que numero poner.
    next_steps: [
      `Entrá por la consola del panel (funciona sin red) y configurá la interfaz con ${r.private_ip}/32, gateway ${r.gateway_ip}.`,
      'Encendé la VM y verificá que salga a internet antes de dar por terminada la migración.',
      `La IP ${r.freed_ip || 'pública'} volvió al pool y puede tomarla otra VM: no la reutilices adentro del huésped.`
    ]
  })
}))

/* --- ISO de arranque ------------------------------------------------------ */

const mountIsoSchema = z.object({
  iso_filename: z.string().min(1).max(255),
  restart_now: z.boolean().optional().default(false)
})
const ejectIsoSchema = z.object({
  restart_now: z.boolean().optional().default(false)
})

/**
 * Las dos guardas que comparten montar y expulsar.
 *
 * `xml_gestionado_por_panel` es la importante: las dos operaciones reconstruyen
 * el XML del dominio entero, y hacerlo sobre uno que escribio otro le borraria
 * todo lo que este generador no conoce. NO alcanza con mirar `managed`: una VM
 * adoptada del host pasa a `managed = true` cuando el panel empieza a
 * administrarla, y su XML sigue siendo ajeno.
 */
function assertPuedeCambiarMedio (vm) {
  if (!vm.xml_gestionado_por_panel) {
    throw ApiError.conflict(
      'El XML de esta VM no lo escribió el panel (es una máquina adoptada del host): ' +
      'cambiarle el medio de arranque desde acá le borraría la configuración hecha a mano.'
    )
  }
  if (vm.admin_suspended) {
    throw ApiError.conflict('La VM está suspendida administrativamente')
  }
}

router.post('/:id/iso', authorizeAny('vms.media.manage.own', 'vms.media.manage.all'),
  validate(mountIsoSchema), asyncHandler(async (req, res) => {
    const vm = await loadVm(Number(req.params.id))
    assertVmAccess(req.user, vm, 'vms.media.manage.own', 'vms.media.manage.all')
    assertSinOperacionEnCurso(vm)
    assertPuedeCambiarMedio(vm)

    const r = await vmProvisioning.mountIso(vm, req.body.iso_filename, { restartNow: req.body.restart_now })

    await audit.record(req, {
      action: 'vm.iso.mount',
      targetType: 'vm',
      targetId: vm.id,
      details: { name: vm.name, iso: req.body.iso_filename, restarted: r.restarted }
    })
    return ok(res, { ...shape(await loadVm(vm.id)), restarted: r.restarted, hot_applied: r.hot_applied })
  }))

router.delete('/:id/iso', authorizeAny('vms.media.manage.own', 'vms.media.manage.all'),
  validate(ejectIsoSchema), asyncHandler(async (req, res) => {
    const vm = await loadVm(Number(req.params.id))
    assertVmAccess(req.user, vm, 'vms.media.manage.own', 'vms.media.manage.all')
    assertSinOperacionEnCurso(vm)
    assertPuedeCambiarMedio(vm)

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
  const usuario = req.body.username || vm.template_default_user || (esWindows ? 'Administrator' : 'vpscp')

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

  // El puerto PUBLICADO, no el interno: el cartel del panel arma con esto el
  // `ssh usuario@ip -p N` que el usuario copia. Con el 22 pelado sobre una IP
  // publica ese comando no conecta -- el acceso va siempre por el puerto sorteado.
  const acceso = await networkEngine.accessForward(vm.id, familia).catch(() => null)

  return ok(res, {
    status: resultado.status,
    mode: modo,
    username: usuario,
    password,
    access_port: acceso ? acceso.public_port : null,
    notes: resultado.notes || null
  })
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
  assertSinOperacionEnCurso(vm)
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

router.post('/:id/suspend', authorize('vms.suspend'), validate(suspendSchema), asyncHandler(async (req, res) => {
  const vm = await loadVm(Number(req.params.id))
  assertSinOperacionEnCurso(vm)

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
  assertPuedeCambiarMedio(vm)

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
  // De donde se entra a esta VM desde afuera de su red de confianza.
  //
  // En PROVEEDOR es su propia IP publica; en LABORATORIO es la direccion del
  // servidor dentro de la red de casa, la MISMA para todas las maquinas -- lo
  // que las distingue es el puerto. Sin esta rama el panel le mostraba a un
  // laboratorio "esta VM no es alcanzable" sobre maquinas que se alcanzan
  // perfectamente, y la unica via ofrecida era la consola.
  const perfil = await networkSettings.getPerfilDeRed()
  const { desdeInternet, desdeLaRed } = direccionesDeAcceso(perfil, shaped.network.ip_address)
  const publicIp = desdeInternet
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

  // Estado real y no el de la base: de esto depende si se ofrecen la consola y
  // los comandos de acceso, y con el cache viejo una VM encendida por fuera del
  // panel aparecia sin ninguna forma de entrar.
  const running = (await vmState.estadoReal(vm)) === 'running'
  // Una VM en NAT compartida no es alcanzable desde internet: no hay comando ni
  // archivo .rdp que darle al usuario, y su unico acceso son las dos consolas
  // del panel.
  //
  // En laboratorio la direccion existe siempre (es la del servidor), asi que lo
  // que decide no es tenerla sino que la VM tenga ESE puerto publicado: sin
  // forward no hay DNAT, y anunciar el 22 o el 3389 mandaria al usuario contra
  // un puerto del propio host. `alcanzable` se resuelve por metodo por eso.
  const reachable = Boolean(publicIp)
  const alcanzable = (fwd) => reachable && (!perfil.laboratorio || Boolean(fwd))
  const puertoDe = (fwd, pordefecto) => fwd ? fwd.public_port : (perfil.laboratorio ? null : pordefecto)
  // Por que no se llega, dicho en los terminos de ESTE panel. En un laboratorio
  // "desde internet" seria una explicacion equivocada: la maquina no se alcanza
  // desde la red de casa, y lo que falta es publicarle el puerto.
  const sinVia = perfil.laboratorio
    ? 'Esta máquina no tiene ese puerto publicado: entrá por la consola del panel, o publicáselo desde Puertos.'
    : 'Esta VM no recibe conexiones desde internet: entrá por la consola del panel.'

  // Una VM que el panel creo VACIA y a la que todavia no se le detecto nada: no
  // hay sistema operativo adentro, ni instalandose siquiera hasta que alguien
  // arranque un ISO.
  //
  // Se distingue de `os_family = 'unknown'` a secas, que es otra cosa: una VM
  // ADOPTADA del host antes de que corriera la deteccion SI tiene un sistema, y
  // ahi ofrecer las dos vias es lo correcto -- una de las dos va a andar. Aca no
  // va a andar ninguna: no hay nada escuchando en el 22 ni en el 3389, y
  // anunciarlos manda al usuario a un cliente que va a dar "conexion rechazada"
  // sin explicarle que el problema es que su maquina esta vacia.
  //
  // `xml_gestionado_por_panel` es lo que separa "la creo el panel" de "estaba en
  // el host": sin eso, una VM adoptada recien inventariada caeria aca tambien.
  const sinSistema = sinSistemaOperativo(vm)

  const methods = []

  // La consola grafica siempre: es out-of-band, funciona aunque la red del
  // huesped este rota. En una VM vacia es ADEMAS la unica via: es la pantalla
  // del hipervisor, asi que muestra el instalador desde el primer segundo, sin
  // depender de que haya un sistema operativo ni un servicio escuchando.
  //
  // Se llama «Consola local» y no por el protocolo que usa por debajo. Al dueno
  // de la VM el protocolo no le dice nada, y ponerlo en la etiqueta ya causo un
  // malentendido caro: la pestana serie decia «SSH» y la gente reportaba que el
  // SSH no andaba cuando lo que no habia era una via externa.
  methods.push({
    type: 'console',
    label: 'Consola local',
    available: running,
    in_browser: true,
    note: sinSistema
      ? 'Esta máquina todavía no tiene sistema operativo, así que la consola gráfica es la única forma de entrar. Montale un ISO y encendela para instalar uno.'
      : undefined,
    recommended: sinSistema
  })

  if (!sinSistema && (vm.os_family === 'windows' || vm.os_family === 'unknown')) {
    // Un forward cerrado a mano no esta en nftables: anunciarlo como disponible
    // manda al usuario contra un puerto que no responde.
    const cerrado = Boolean(rdpForward && !rdpForward.enabled)
    methods.push({
      type: 'rdp',
      label: 'Escritorio remoto (RDP)',
      available: alcanzable(rdpForward) && !cerrado,
      host: alcanzable(rdpForward) ? publicIp : null,
      // La de la red local, solo cuando es OTRA que la anunciada (o sea, cuando
      // hay nombre publico). Desde la casa el nombre suele no resolver hacia
      // adentro -- el router tipico no hace NAT loopback --, asi que quien esta
      // ahi necesita esta.
      lan_host: alcanzable(rdpForward) ? desdeLaRed : null,
      // En null cuando no hay a donde conectarse, igual que `host`: un puerto
      // suelto sin direccion es un dato huerfano, y la ventana de consola lo
      // renderizaba como «:3389», que parece una direccion y no lo es.
      port: alcanzable(rdpForward) ? puertoDe(rdpForward, 3389) : null,
      username: defaultUser,
      note: !alcanzable(rdpForward)
        ? sinVia
        : (cerrado ? 'El puerto de acceso RDP está cerrado: volvé a abrirlo desde Puertos.' : undefined),
      recommended: vm.os_family === 'windows' && alcanzable(rdpForward) && !cerrado
    })
  }

  if (!sinSistema && (vm.os_family === 'linux' || vm.os_family === 'unknown')) {
    // La terminal del panel NO es un cliente SSH: es la consola serie de libvirt
    // (ver services/serialConsole.js), tan out-of-band como la grafica. Por eso
    // `available` mira si la VM esta encendida y no si tiene IP publica: sin esa
    // distincion, una VM NAT mostraba el boton "Abrir" deshabilitado sobre una
    // consola que funciona perfectamente.
    //
    // `host` en null es lo que hace que el panel no muestre un `ssh usuario@ip`
    // que no anda desde ningun lado donde el usuario este.
    const porSsh = alcanzable(sshForward)
    methods.push({
      type: 'serial',
      label: porSsh ? 'SSH' : 'Terminal del panel',
      available: running,
      host: porSsh ? publicIp : null,
      lan_host: porSsh ? desdeLaRed : null,
      port: porSsh ? puertoDe(sshForward, 22) : null,
      username: defaultUser,
      in_browser: true,
      note: porSsh
        ? undefined
        : (perfil.laboratorio
            ? 'Consola serie del panel, out-of-band: anda aunque la VM no tenga red. Para un comando SSH desde tu red, publicale el puerto 22 desde Puertos.'
            : 'Consola serie del panel, out-of-band: anda aunque la VM no tenga red. Esta VM no es alcanzable desde internet, así que no hay un comando SSH externo.'),
      recommended: vm.os_family === 'linux'
    })
  }

  // Si el qemu-guest-agent contesta. Es el unico canal por el que el panel puede
  // entrar a la VM sin depender de su red, y de el dependen tres cosas que el
  // usuario va a buscar y no va a encontrar si falta: reconfigurar la red,
  // restablecer la contrasena con la VM encendida, y la deteccion fina del SO.
  //
  // Solo se pregunta con la VM prendida: apagada la respuesta seria siempre "no
  // responde", que no informa nada y ademas cuesta 5 segundos de timeout.
  //
  // Importa sobre todo en las VMs instaladas a mano: las imagenes cloud traen el
  // agente, un ISO de instalacion no.
  const agente = running ? (await guestAgent.isResponsive(vm.name) ? 'ok' : 'ausente') : 'desconocido'

  return ok(res, {
    os_family: vm.os_family,
    os_name: vm.os_name,
    os_variant: vm.os_variant,
    windows_branch: vm.windows_branch,
    os_detected_at: vm.os_detected_at,
    // De donde salio el dato: no es lo mismo que lo haya dicho el sistema que
    // corre a que se haya leido del disco. La pantalla lo aclara en vez de
    // afirmar de mas.
    os_detected_source: vm.os_detected_source,
    agente,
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

  // La direccion del archivo sale del perfil, igual que en `/connection`: en un
  // laboratorio es la del servidor en la red de casa, y el `.rdp` es
  // exactamente igual de util ahi -- lo unico que no llega es desde internet.
  const perfil = await networkSettings.getPerfilDeRed()
  // La anunciada: un `.rdp` se baja del panel y se abre desde donde sea, no
  // necesariamente desde la misma red que el servidor.
  const { desdeInternet: direccion } = direccionesDeAcceso(perfil, vm.ip_address)
  if (!direccion) {
    throw ApiError.badRequest(perfil.laboratorio
      ? 'Este panel todavia no tiene cargada la direccion del servidor en tu red: sin eso no se puede armar un .rdp'
      : 'Esta VM no tiene IP publica dedicada: no se puede generar un .rdp')
  }
  if (vm.os_family === 'linux') {
    throw ApiError.badRequest('Esta VM corre Linux: usá SSH o la consola del panel, no RDP')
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

  // En laboratorio NO hay caida al 3389: sin forward no hay DNAT, y ese puerto
  // en la direccion del servidor es del host, no de la VM. Servir el archivo
  // igual apuntaria el cliente RDP a otra maquina.
  if (perfil.laboratorio && !fwd) {
    throw ApiError.badRequest('Esta maquina no tiene publicado su puerto de escritorio remoto: abrilo desde Puertos y volve a bajar el archivo')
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
    `full address:s:${direccion}:${port}`,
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
