'use strict'

const net = require('node:net')
const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const config = require('../config')
const hostInventory = require('../services/hostInventory')
const audit = require('../middleware/audit')
const billing = require('../services/billing')
const networkEngine = require('../services/networkEngine')
const trialAccounts = require('../services/trialAccounts')
const networkSettings = require('../services/networkSettings')
const privateIpAllocator = require('../services/privateIpAllocator')
const vmProvisioning = require('../services/vmProvisioning')
const { validate } = require('../middleware/validate')
const { authenticate, authorize, hasPermission } = require('../middleware/auth')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Operaciones de red que no cuelgan de una VM particular. `resync` es
 * soporte/debug (fuerza reconciliar el ruleset contra la base). `cutover` es
 * la operacion critica de una sola vez que pasa de "hoy sin filtro entrante"
 * a deny-by-default -exclusiva de superadmin, auditada, con su propio
 * runbook (docs/runbook-network.md). Ninguna corre sola: alguien tiene que
 * invocarla explicitamente.
 */

const router = express.Router()
router.use(authenticate)


/**
 * Lo que el asistente de alta necesita saber de la red, y NADA MAS.
 *
 * No es un `GET /network/bridges` recortado: es otro recurso. Al usuario no le
 * interesa que bridges hay -- ni tiene por que saber que existe un `vmlan` --,
 * le interesa si puede pedir una IP publica y cuanto le va a costar. Devolviendo
 * solo eso, la topologia (subredes, gateways, la IP de salida compartida) no
 * sale del backend en ningun momento, y no hace falta darle a un usuario comun
 * `network.bridges.read`, que es un permiso de infraestructura y ademas habilita
 * `GET /network/bridges/:id`.
 *
 * Se autoriza con `vms.create`, que el rol Usuario ya tiene: si podes crear una
 * VM, podes saber que opciones de red tiene esa VM.
 */
router.get('/options', authorize('vms.create'), asyncHandler(async (req, res) => {
  const [dedicated, nat] = await Promise.all([
    db('network_bridges').where({ mode: 'dedicated_ip', enabled: true }).first(),
    db('network_bridges').where({ mode: 'nat_shared', enabled: true }).first()
  ])
  const [{ free }] = await db('ip_pool').where({ status: 'free' }).count({ free: 'id' })
  const settings = await billing.getSettings()
  const pricePerHour = Number(settings.price_per_public_ip_hour)
  const esTrial = await trialAccounts.esTrial(req.user.id)

  // POR QUE no se puede pedir una publica, cuando no se puede. El booleano solo
  // no alcanza desde que hay mas de un motivo: "no hay IPs libres" y "tu cuenta
  // todavia no compro creditos" se arreglan de formas completamente distintas, y
  // mostrar el mensaje equivocado manda al usuario a esperar a que se libere una
  // direccion cuando en realidad le falta pagar.
  //
  // El orden importa: el trial va PRIMERO porque es la condicion del usuario y
  // tiene una accion clara de su lado. Decirle que no quedan IPs a alguien que
  // igual no podria pedirla seria mandarlo a esperar algo que no lo desbloquea.
  // `disabled` va PRIMERO y le gana a todo: es el unico motivo que no depende ni
  // de la cuenta ni de cuantas direcciones quedan. Con la oferta apagada da igual
  // que el pool este lleno y que la cuenta haya pagado -- no hay IP para nadie--,
  // y decir cualquier otra cosa manda al usuario a resolver algo que no lo
  // destraba.
  // `homelab` va ANTES que todo, incluso que `disabled`: es el unico motivo que
  // no describe una situacion sino la naturaleza del panel. Con la red privada
  // no hay pool, no hay bridge dedicado y no hay nada que se destrabe -- decir
  // "el operador apago la oferta" invitaria a preguntar cuando la enciende.
  const perfil = await networkSettings.getPerfilDeRed()
  const reason = perfil.laboratorio
    ? 'homelab'
    : !perfil.ofrecePublicas
        ? 'disabled'
        : !dedicated
            ? 'no_bridge'
            : esTrial
              ? 'trial'
              : Number(free) === 0 ? 'no_ips' : null

  return ok(res, {
    // Para que el asistente de alta pueda hablar del producto que este panel es
    // de verdad: sin esto tendria que deducirlo del `reason`, y un `reason` es
    // el motivo de UN rechazo, no una descripcion de la topologia.
    operation_mode: perfil.mode,
    public_ip: {
      // El asistente tiene que poder DESHABILITAR el check y explicar por que,
      // en vez de dejar completar todo el formulario para fallar con un 409 al
      // confirmar, que es lo que pasaba antes.
      //
      // Se calcula para QUIEN PREGUNTA. Un administrador que da de alta una VM
      // para otra persona ve sus propias condiciones, asi que el check le va a
      // aparecer habilitado aunque el dueño sea una cuenta de prueba: ahi decide
      // `vmProvisioning.createVm`, que pregunta por el dueño y devuelve el motivo.
      // Es una pantalla que solo ven administradores y el rechazo lo explica.
      // La otra mitad --lo que le pasa al DUEÑO-- vive en dos lugares que ya
      // existen y no hace falta duplicar aca: `excepcion_trial_ip` de
      // `POST /vms/:id/edit-preview` para la edicion, y el `is_trial` de cada
      // fila de `GET /users` para el asistente de alta.
      available: !reason,
      reason,
      // Precio BASE. Un plan puede pisarlo con el suyo: el desglose fino sale de
      // `effective_public_ip_price_per_hour` de cada plan (ver routes/plans.js).
      // Solo la horaria: la unidad de venta la aplica el frontend, que ya tiene
      // la tabla de conversion. Ver el comentario de `routes/plans.js`.
      price_per_hour: pricePerHour,
      // Cuantas quedan es informacion de capacidad: se le da a quien administra
      // el pool. Al usuario le alcanza con el booleano de arriba.
      free_ips: hasPermission(req.user, 'ippool.read') ? Number(free) : undefined
    },
    private: { available: Boolean(nat) }
  })
}))

router.post('/resync', authorize('network.resync'), asyncHandler(async (req, res) => {
  await networkEngine.syncAllRules()
  await audit.record(req, { action: 'network.resync', targetType: 'network' })
  return ok(res, { synced: true })
}))

router.post('/cutover', authorize('network.cutover'), asyncHandler(async (req, res) => {
  const settings = await db('network_settings').where({ id: 1 }).first()
  if (settings && settings.cutover_active) {
    throw ApiError.conflict('El cutover a deny-by-default ya esta activo')
  }

  await db('network_settings').where({ id: 1 }).update({ cutover_active: true, cutover_at: db.fn.now(), updated_at: db.fn.now() })
  await networkEngine.syncAllRules()

  await audit.record(req, { action: 'network.cutover', targetType: 'network', details: { note: 'deny-by-default activado; ip filter FORWARD sigue en accept, cambiarla a mano segun el runbook' } })
  return ok(res, { cutover_active: true })
}))

/* --- Modo de operacion -----------------------------------------------------
 *
 * Proveedor (el de siempre: pool de IPv4 publicas por el tunel) o laboratorio
 * (NAT puro sobre una red privada, sin ninguna direccion publica). Ver
 * `migrations/20260813000004_modo_de_operacion.js` para el porque de cada campo.
 *
 * LA LECTURA ES PARA CUALQUIER SESION, la escritura es de superadmin. Eso no es
 * un descuido: el modo decide que le muestra el panel a TODO el mundo -- si el
 * asistente ofrece IP publica, si el detalle de una VM habla de internet o de la
 * red de casa, si el menu tiene «IPs públicas»--, asi que cada pantalla necesita
 * saberlo. Lo que se publica en esa lectura es como esta armado el panel, no
 * como esta armada la red: la direccion de publicacion, la interfaz de salida y
 * las redes de confianza SOLO salen para quien puede cambiarlas.
 */

const ipv4 = z.string().refine((v) => net.isIPv4(v), { message: 'Debe ser una IPv4 valida' })

const cidrLista = z.string().max(255).refine((v) => networkSettings.listaDeTexto(v).every(esCidrValido), {
  message: 'Tiene que ser una lista de CIDR IPv4 separados por coma, ej. 192.168.1.0/24'
})

function esCidrValido (texto) {
  const [ip, prefijo] = String(texto).split('/')
  if (!net.isIPv4(ip)) return false
  const n = Number(prefijo)
  return prefijo !== undefined && Number.isInteger(n) && n >= 0 && n <= 32
}

/** Rango `[primera, ultima]` de un CIDR, para comparar solapamientos. */
function rangoDe (cidrTexto) {
  const { network, broadcast } = privateIpAllocator.parseCidr(cidrTexto)
  return [network, broadcast]
}

function seSolapan (a, b) {
  const [a1, a2] = rangoDe(a)
  const [b1, b2] = rangoDe(b)
  return a1 <= b2 && b1 <= a2
}

/**
 * `null` para el campo vacio, y no cadena vacia.
 *
 * Es lo que hace que "no configurado" signifique "usa el default del modo": con
 * `''` guardado, `Number('') || default` sigue cayendo al default pero
 * `s.uplink_interface || 'wg0'` tambien -- y el dia que alguno de esos lectores
 * cambie a `?? `, el panel empezaria a emitir `oifname ""`. Se normaliza una vez
 * aca en vez de confiar en la falsedad de la cadena vacia en cinco lugares.
 */
const opcionalTexto = (schema) => z.union([z.literal('').transform(() => null), z.null(), schema]).optional()

const modeSchema = z.object({
  operation_mode: z.enum(networkSettings.MODOS),
  uplink_interface: opcionalTexto(z.string().trim().max(32).regex(/^[A-Za-z0-9._@-]+$/, 'Nombre de interfaz invalido')),
  publish_address: opcionalTexto(ipv4),
  /**
   * Con que direccion se llega DESDE INTERNET. Opcional, y puede ser un nombre.
   *
   * Misma validacion permisiva que `vpn_endpoint_host` y por el mismo motivo: no
   * se comprueba contra el DNS: un DDNS recien creado todavia no resuelve.
   *
   * Que ESTA acepte un nombre y `publish_address` no, doce lineas mas arriba, no
   * es una inconsistencia: aquella se interpola cruda en un `ip daddr` de
   * nftables, que no sabe re-resolver nada, y esta no toca el ruleset ni de
   * lejos -- es lo que el panel le MUESTRA a una persona.
   */
  public_hostname: opcionalTexto(z.string().trim().max(190).regex(/^[A-Za-z0-9._:-]+$/, 'Tiene que ser una IP o un nombre de dominio')),
  trusted_cidrs: opcionalTexto(cidrLista),
  public_port_max: z.union([z.null(), z.coerce.number().int().min(1).max(65535)]).optional(),
  reserved_host_ports: opcionalTexto(z.string().max(255).refine(
    (v) => networkSettings.listaDeTexto(v).every((p) => /^\d+$/.test(p) && Number(p) >= 1 && Number(p) <= 65535),
    { message: 'Tiene que ser una lista de puertos separados por coma, ej. 8096, 32400' }
  )),
  // Un nombre de DNS o una IP. No se valida contra el DNS a proposito: un DDNS
  // recien creado todavia no resuelve, y rechazarlo obligaria a configurar el
  // panel en un orden que no siempre se puede.
  vpn_endpoint_host: opcionalTexto(z.string().trim().max(190).regex(/^[A-Za-z0-9._:-]+$/, 'Tiene que ser una IP o un nombre de dominio')),
  vpn_mtu: z.union([z.null(), z.coerce.number().int().min(576).max(9000)]).optional()
})

/** Lo que ve cualquiera con sesion: el modo y, si hay, donde se publica. */
function modoPublico (perfil) {
  return {
    operation_mode: perfil.mode,
    // La direccion de publicacion SI sale para todos, y es a proposito: es
    // literalmente lo que el usuario tiene que escribir en su cliente de SSH
    // para entrar a su propia maquina. Esconderla haria que el panel publicara
    // un puerto y no dijera donde. En proveedor va `null` -- ahi la direccion es
    // la de cada VM, y esa ya la muestra el detalle de la VM.
    publish_address: perfil.publishAddress,
    // Sale para todos por el mismo motivo que la de arriba: es lo que el usuario
    // escribe para llegar a su maquina, y esconderla dejaria al panel publicando
    // un puerto sin decir donde.
    public_hostname: perfil.publicHostname,
    offers_public_ip: perfil.ofrecePublicas
  }
}

router.get('/mode', asyncHandler(async (req, res) => {
  const perfil = await networkSettings.getPerfilDeRed()
  const publico = modoPublico(perfil)
  if (!hasPermission(req.user, 'network.mode.manage')) return ok(res, publico)

  const s = await networkSettings.getSettings()
  return ok(res, {
    ...publico,
    operation_mode_changed_at: s.operation_mode_changed_at,
    // Los valores CRUDOS de la fila, no los resueltos: el formulario tiene que
    // poder distinguir "vacio, usa el default" de "cargado con el mismo valor
    // que el default". Si se le devolvieran los resueltos, guardar sin tocar
    // nada convertiria todos los defaults en valores fijos, y el panel dejaria
    // de seguir al `.env` para siempre sin que nadie lo haya decidido.
    uplink_interface: s.uplink_interface,
    publish_address_raw: s.publish_address,
    public_hostname_raw: s.public_hostname,
    trusted_cidrs: s.trusted_cidrs,
    public_port_max: s.public_port_max,
    reserved_host_ports: s.reserved_host_ports,
    vpn_endpoint_host: s.vpn_endpoint_host,
    vpn_mtu: s.vpn_mtu,
    // Y los EFECTIVOS al lado, que es lo que de verdad esta rigiendo. Sin esto,
    // un campo vacio no dice nada: el operador no puede saber si su VPN esta
    // emitiendo 1340 o 1420 sin ir a leer el `.env` por SSH.
    effective: {
      uplink_interface: perfil.uplinkInterface,
      publish_address: perfil.publishAddress,
      public_hostname: perfil.publicHostname,
      trusted_cidrs: perfil.trustedCidrs,
      public_port_max: perfil.publicPortMax,
      reserved_host_ports: perfil.reservedHostPorts,
      vpn_endpoint_host: perfil.vpnEndpointHost,
      vpn_mtu: perfil.vpnMtu,
      uses_masquerade: perfil.usaMasquerade,
      uses_mark_routing: perfil.usaRuteoPorMarca
    }
  })
}))

/**
 * Las interfaces del host con sus IPv4, para que el formulario las OFREZCA.
 *
 * Va aca y no en `/host`: quien configura el modo necesita este dato y solo
 * este, y `/host` es la pantalla de capacidad (CPU, RAM, disco) con su propio
 * permiso. Un nombre de interfaz mal tipeado no falla al guardar sino despues,
 * cuando el `masquerade` queda acotado a algo que no existe y las VMs se quedan
 * sin internet sin que nada lo relacione con este formulario.
 */
router.get('/host-interfaces', authorize('network.mode.manage'), asyncHandler(async (_req, res) => {
  return ok(res, await hostInventory.ipv4Interfaces())
}))

router.put('/mode', authorize('network.mode.manage'), validate(modeSchema), asyncHandler(async (req, res) => {
  const body = req.body
  const laboratorio = body.operation_mode === networkSettings.MODO_LABORATORIO

  // --- Lo que no se puede guardar a medias -----------------------------------
  //
  // Los dos campos obligatorios del laboratorio se exigen ACA y no en el schema
  // porque solo son obligatorios en un modo. Sin ellos el panel quedaria
  // diciendo que es un laboratorio mientras el generador no puede emitir ni la
  // salida a internet de las VMs ni un solo puerto publicado: un estado que
  // nadie eligio y que desde la pantalla se ve igual que uno que funciona.
  if (laboratorio) {
    const faltan = []
    if (!body.uplink_interface) faltan.push('la interfaz por la que el servidor sale a internet')
    if (!body.publish_address) faltan.push('la dirección del servidor en tu red, donde se publican los puertos')
    if (faltan.length) {
      throw ApiError.badRequest(
        `Para pasar a modo laboratorio falta ${faltan.join(' y ')}. Sin eso las máquinas se quedan ` +
        'sin salida a internet y no hay dónde publicarles un puerto.'
      )
    }
  }

  // --- Solapamientos que tumbarian el ruleset entero -------------------------
  //
  // Un `set` de nftables con `flags interval` rechaza elementos superpuestos, y
  // un set invalido no tumba una regla: invalida el ruleset COMPLETO al validar,
  // `nftApply` deja la tabla vigente intacta y el panel cree que aplico. El
  // generador tiene su propia red de contencion (`sinSolapamientos`), pero
  // rechazar ACA es lo unico que le dice al operador cual de sus CIDR es el
  // problema -- alla se descarta en silencio.
  const confianza = networkSettings.listaDeTexto(body.trusted_cidrs)
  if (confianza.length) {
    const subredesNat = await db('network_bridges')
      .where({ mode: 'nat_shared' }).whereNotNull('subnet_cidr').pluck('subnet_cidr')
    const vpnCidr = config.network.vpn.cidr

    for (const c of confianza) {
      const choque = [...subredesNat, ...(vpnCidr ? [vpnCidr] : [])].find((otro) => seSolapan(c, otro))
      if (choque) {
        throw ApiError.badRequest(
          `La red de confianza ${c} se superpone con ${choque}, que ya usa el panel (la subred de las ` +
          'máquinas o el pool de la VPN). Elegí un rango que no la incluya: si no, el firewall no ' +
          'distingue entre "mi casa" y "las máquinas", y deja de poder aplicarse entero.'
        )
      }
    }
  }

  const anterior = await networkSettings.getSettings()
  const cambiaModo = anterior.operation_mode !== body.operation_mode

  await db('network_settings').where({ id: 1 }).update({
    operation_mode: body.operation_mode,
    // Solo se sella cuando el modo CAMBIA. Editar la interfaz de salida sin
    // alternar no es un cambio de modo, y pisar la fecha ahi haria que la
    // pantalla dijera "en laboratorio desde hoy" sobre un panel que lleva meses.
    ...(cambiaModo ? { operation_mode_changed_at: db.fn.now() } : {}),
    uplink_interface: body.uplink_interface ?? null,
    publish_address: body.publish_address ?? null,
    public_hostname: body.public_hostname ?? null,
    trusted_cidrs: confianza.length ? confianza.join(',') : null,
    public_port_max: body.public_port_max ?? null,
    reserved_host_ports: networkSettings.listaDeTexto(body.reserved_host_ports).join(',') || null,
    vpn_endpoint_host: body.vpn_endpoint_host ?? null,
    vpn_mtu: body.vpn_mtu ?? null,
    updated_at: db.fn.now()
  })
  // Antes del sync, no despues: el generador pide el perfil y con el cache vivo
  // regeneraria el ruleset del modo VIEJO -- hasta un minuto de firewall que no
  // corresponde, justo en la operacion que mas lo cambia.
  networkSettings.invalidateSettings()

  const perfil = await networkSettings.getPerfilDeRed()

  // --- Avisos: lo que el panel NO puede arreglar solo ------------------------
  //
  // Son avisos y no errores. Todos describen cosas que se resuelven fuera del
  // panel (una interfaz que todavia no levanto, una VM que quedo de otro modo),
  // y bloquear el cambio por ellas dejaria al operador sin poder alternar
  // justamente cuando esta armando la instalacion.
  const avisos = []

  if (perfil.uplinkInterface && !(await hostInventory.linkExists(perfil.uplinkInterface))) {
    avisos.push(
      `El servidor no tiene ninguna interfaz llamada "${perfil.uplinkInterface}". Mientras no exista, ` +
      'las máquinas no van a tener salida a internet.'
    )
  }

  if (laboratorio && perfil.publishAddress) {
    const propias = (await hostInventory.ipv4Interfaces())
      .flatMap((i) => i.addresses.map((a) => a.address))
    if (propias.length && !propias.includes(perfil.publishAddress)) {
      avisos.push(
        `La dirección ${perfil.publishAddress} no está puesta en ninguna interfaz de este servidor ` +
        `(tiene ${propias.join(', ')}). Los puertos publicados no van a responder hasta que coincidan.`
      )
    }
  }

  // A donde apunta HOY el nombre publico. Es un dato, no una validacion: se
  // muestra para que un nombre mal tipeado se vea en el acto y no dentro de un
  // mes, cuando alguien no pueda entrar. No se compara contra la IP publica de
  // esta conexion -- averiguarla pediria una llamada saliente a un tercero, que
  // es una dependencia nueva y una fuente de falsas alarmas: un servicio caido
  // se leeria como "tu DDNS esta mal".
  if (laboratorio && perfil.publicHostname) {
    const resuelve = await hostInventory.resolveIpv4(perfil.publicHostname)
    avisos.push(resuelve.length
      ? `${perfil.publicHostname} apunta hoy a ${resuelve.join(', ')}. El panel no mantiene ese registro: ` +
        'lo actualiza tu router o tu cliente de DNS dinámico.'
      : `${perfil.publicHostname} todavía no resuelve a ninguna dirección. Se guardó igual —un DDNS recién ` +
        'creado tarda en propagarse—, pero mientras tanto nadie va a poder llegar por ese nombre.')
  }

  if (laboratorio) {
    const conPublica = await db('vms').whereNotNull('ip_pool_id').count({ n: 'id' }).first()
    if (Number(conPublica.n) > 0) {
      avisos.push(
        `Hay ${conPublica.n} máquina(s) que todavía tienen una dirección asignada de cuando el panel ` +
        'era un proveedor. No se les quita nada, pero una dirección solo se usa si este servidor la ' +
        'tiene puesta en alguna interfaz, y las del proveedor llegaban por el túnel: esas máquinas ' +
        'pasan a publicar en la dirección del servidor, como las demás. Para soltar esas direcciones ' +
        'hay que editar cada máquina y sacarle la dirección dedicada.'
      )
    }
    const legacy = await db('vms')
      .join('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
      .where('network_bridges.mode', 'dedicated_ip').count({ n: 'vms.id' }).first()
    if (Number(legacy.n) > 0) {
      avisos.push(
        `Hay ${legacy.n} máquina(s) en el modo anterior, con la IP pública configurada adentro del ` +
        'huésped. En modo laboratorio el panel no les genera ninguna regla: hay que migrarlas a NAT ' +
        'antes de que vuelvan a tener red.'
      )
    }
  }

  // El firewall se regenera SIEMPRE, aunque el modo no haya cambiado: los campos
  // de este formulario (la interfaz de salida, la direccion de publicacion, las
  // redes de confianza) se escriben todos dentro del ruleset.
  let syncError = null
  try {
    await networkEngine.syncAllRules()
  } catch (err) {
    // No se revierte el guardado. La base es la verdad y el ruleset se
    // reconcilia solo cada 15 minutos, o a mano con `POST /network/resync`;
    // deshacer aca dejaria el caso peor -- ajustes viejos, reglas nuevas.
    syncError = err.message
    avisos.push(`Los ajustes quedaron guardados pero el firewall no se pudo regenerar: ${err.message}. Probá "Reaplicar reglas".`)
  }

  await audit.record(req, {
    action: 'network.mode.update',
    targetType: 'network',
    details: {
      from: anterior.operation_mode,
      to: body.operation_mode,
      uplink_interface: perfil.uplinkInterface,
      publish_address: perfil.publishAddress,
      public_hostname: perfil.publicHostname,
      rules_applied: !syncError
    }
  })

  return ok(res, { ...modoPublico(perfil), warnings: avisos })
}))

/* --- Oferta de IP publica dedicada ----------------------------------------
 *
 * El interruptor y la migracion son DOS operaciones, no una. Apagar la oferta
 * es instantaneo y reversible; mover las VMs que ya tienen IP le cambia la
 * direccion a clientes reales y no se deshace (la IP vuelve al pool y puede
 * tomarla otro). Fusionarlas en un solo PUT haria que un fallo a mitad de lote
 * dejara la mitad migrada y el flag en un estado que nadie eligio.
 */

const dedicatedIpSchema = z.object({ enabled: z.boolean() })

/** Filas de VMs con IP publica, con lo que hace falta para decidir y para mostrar. */
async function vmsConPublica () {
  return db('vms')
    .join('users', 'users.id', 'vms.owner_user_id')
    .join('ip_pool', 'ip_pool.id', 'vms.ip_pool_id')
    .leftJoin('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .whereNotNull('vms.ip_pool_id')
    .select(
      'vms.id as vm_id', 'vms.name as vm_name', 'vms.owner_user_id', 'vms.hourly_rate',
      'vms.last_known_state', 'users.email as owner_email',
      'ip_pool.ip_address', 'network_bridges.mode as bridge_mode'
    )
    .orderBy('vms.id')
}

router.get('/dedicated-ip', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const settings = await networkSettings.getSettings()
  const filas = await vmsConPublica()
  return ok(res, {
    // El interruptor y el modo son dos cosas, y la pantalla necesita las dos: en
    // laboratorio no se entregan direcciones aunque el interruptor este en `on`,
    // y ese `on` no es basura -- es lo que hace que volver a proveedor devuelva
    // la oferta tal como estaba, sin que nadie tenga que acordarse de
    // reencenderla.
    operation_mode: settings.operation_mode,
    dedicated_ip_enabled: Boolean(settings.dedicated_ip_enabled),
    dedicated_ip_disabled_at: settings.dedicated_ip_disabled_at,
    assigned_public_ips: filas.length,
    legacy_dedicated_ip_vms: filas.filter((f) => f.bridge_mode === 'dedicated_ip').length
  })
}))

router.put('/dedicated-ip', authorize('network.public_ip.manage'), validate(dedicatedIpSchema), asyncHandler(async (req, res) => {
  const { enabled } = req.body
  await db('network_settings').where({ id: 1 }).update({
    dedicated_ip_enabled: enabled,
    // Se sella al apagar y se limpia al encender, igual que `cutover_at`: la
    // pantalla necesita poder decir DESDE CUANDO esta cortado.
    dedicated_ip_disabled_at: enabled ? null : db.fn.now(),
    updated_at: db.fn.now()
  })
  // Sin esto el corte tardaria hasta un minuto en verse (TTL del cache), y el
  // operador que lo apaga porque se quedo sin IPs no tiene un minuto.
  networkSettings.invalidateSettings()

  await audit.record(req, { action: 'network.public_ip.toggle', targetType: 'network', details: { enabled } })
  return ok(res, await networkSettings.getSettings())
}))

router.get('/dedicated-ip/migration-preview', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const filas = await vmsConPublica()
  const elegibles = filas.filter((f) => f.bridge_mode !== 'dedicated_ip')
  const bloqueadas = filas.filter((f) => f.bridge_mode === 'dedicated_ip')

  return ok(res, {
    eligible: elegibles,
    legacy_blocked: bloqueadas,
    summary: {
      vms: elegibles.length,
      // Cuantas PERSONAS se enteran del cambio, que es el numero que importa
      // antes de apretar: dos VMs de un mismo cliente son un solo aviso.
      clients: new Set(elegibles.map((f) => f.owner_user_id)).size,
      legacy_vms: bloqueadas.length
    }
  })
}))

router.post('/dedicated-ip/migrate', authorize('network.public_ip.manage'), asyncHandler(async (req, res) => {
  const candidatas = await db('vms').whereNotNull('ip_pool_id').orderBy('id').select('id')

  const resultados = []
  for (const { id } of candidatas) {
    try {
      resultados.push(await vmProvisioning.migrateVmOffDedicatedIp(id))
    } catch (err) {
      // Una VM que revienta no aborta el lote: se anota y se sigue. Perder las
      // 39 restantes por la numero 7 seria dejar el trabajo a medio hacer y sin
      // forma de saber donde quedo.
      resultados.push({ vmId: id, skipped: 'error', error: err.message })
    }
  }

  // Un solo ruleset al final y no uno por VM: regenerarlo entero es instantaneo
  // (ver networkEngine) y hacerlo N veces solo multiplica el trabajo. Si falla,
  // se loguea y no se aborta la respuesta: la base ya es la verdad y un
  // `POST /network/resync` reconcilia despues.
  await networkEngine.syncAllRules().catch((err) => {
    console.error(`[network] no se pudo reconciliar el ruleset tras migrar a NAT: ${err.message}`)
  })

  const migradas = resultados.filter((r) => r && r.migrated)
  const salteadas = resultados.filter((r) => r && r.skipped)

  await audit.record(req, {
    action: 'network.public_ip.migrate',
    targetType: 'network',
    details: {
      migrated: migradas.map((m) => ({ vmId: m.vmId, name: m.name, freedIp: m.freedIp })),
      skipped: salteadas.map((s) => ({ vmId: s.vmId, name: s.name, reason: s.skipped }))
    }
  })

  return ok(res, { migrated: migradas, skipped: salteadas })
}))

module.exports = router
