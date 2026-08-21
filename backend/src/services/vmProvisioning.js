'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const path = require('node:path')

const db = require('../db/knex')
const config = require('../config')
const billing = require('./billing')
const hostCapacity = require('./hostCapacity')
const trialAccounts = require('./trialAccounts')
const networkSettings = require('./networkSettings')
const macAddress = require('./macAddress')
const privateIpAllocator = require('./privateIpAllocator')
const diskImage = require('./diskImage')
const cloudInit = require('./cloudInit')
const isoLibrary = require('./isoLibrary')
const templateKit = require('./templateKit')
const libvirtXml = require('./libvirtXml')
const libvirtDomain = require('./libvirtDomain')
const vmState = require('./vmState')
const networkEngine = require('./networkEngine')
// la base y de la config. Ninguno de los dos vuelve a `vmProvisioning`.
const windowsNetwork = require('./windowsNetwork')
const guestNetwork = require('./guestNetwork')
const windowsCredentials = require('./windowsCredentials')
const windowsFirstBoot = require('./windowsFirstBoot')
const { ApiError } = require('../utils/errors')

/**
 * Orquesta el ciclo de vida completo de una VM. Patron general: una
 * transaccion SQL corta que solo reserva estado en la base (cuota, IP, MAC,
 * fila en `provisioning`), y despues -fuera de la transaccion- los efectos de
 * sistema (qemu-img, virsh, ip route). Si algo de eso falla, se compensa a
 * mano: libvirt no participa de una transaccion de MariaDB.
 *
 * `reinstallVm` vuelve a instalar la MISMA plantilla sobre una VM existente.
 * Durante mucho tiempo no existio, y el motivo era bueno: el estado intermedio
 * mas peligroso del panel es una VM a medio reclonar, con la IP todavia
 * asignada. Ese miedo no se ignoro, se resolvio -- el disco y el seed nuevos se
 * construyen COMPLETOS al lado de los viejos y recien ahi se intercambian con
 * `rename(2)`, que es atomico. Nunca existe el instante "sin disco", y todo lo
 * que puede fallar (imagen corrupta, disco lleno, cloud-localds ausente) falla
 * ANTES de tocar nada, dejando la VM exactamente como estaba.
 */

/** NetBIOS corta en 15 caracteres; un nombre mas largo deja la VM sin renombrar. */
function windowsHostname (name) {
  return name.slice(0, 15).replace(/-+$/, '') || 'vpscp'
}

/**
 * A que bridge va la VM.
 *
 * En el ciber hay UN bridge y todas las maquinas van ahi. Se sigue resolviendo
 * por funcion en vez de leer una constante porque el `is_default` de la base es
 * lo que permite mover todas las altas nuevas a otro bridge sin tocar codigo --
 * por ejemplo para probar una subred distinta sin migrar las sesiones vivas.
 */
async function resolveBridge ({ networkBridgeId } = {}, trx = db) {
  const q = trx('network_bridges').where({ enabled: true })
  const bridge = networkBridgeId
    ? await q.where({ id: networkBridgeId }).first()
    : await q.where({ is_default: true }).first()
  if (!bridge) throw ApiError.badRequest('No hay ningun bridge habilitado para crear la maquina')
  return bridge
}

/** Lo unico que el body puede decir sobre la red: en que bridge va. */
function bridgeRequestFrom (body) {
  return { networkBridgeId: body.network_bridge_id }
}

/** Marca la VM como "hay una operacion de sistema en curso": evita mutaciones concurrentes. */
async function beginOp (vmId, state, trx = db) {
  const rows = await trx('vms')
    .where({ id: vmId })
    .whereNotIn('last_known_state', ['provisioning', 'deleting'])
    .update({ last_known_state: state, updated_at: trx.fn.now() })
  if (rows === 0) throw ApiError.conflict(`La VM ${vmId} tiene una operacion en curso`)
}

/**
 * Arma el seed NoCloud correspondiente a la plantilla. Devuelve la ruta del ISO
 * y la password inicial generada (si hubo). El mismo ISO sirve para Linux
 * (cloud-init) y Windows (cloudbase-init con datasource NoCloud).
 *
 * `forcePassword` genera contrasena aunque venga clave SSH. Lo usa la
 * reinstalacion: la clave publica del usuario se conserva, pero una reinstalacion
 * que no devuelva NINGUNA credencial deja al dueno sin forma de comprobar que su
 * maquina volvio -- y si la clave que tenia guardada se le perdio, sin forma de
 * entrar.
 *
 * `destPath` escribe el ISO en otro lado. Ver `cloudInit.generateSeedIso`.
 */
async function buildSeed ({ template, vmName, uuid, sshPublicKey, network, forcePassword = false, destPath = null }) {
  const { ipAddress, prefixLen, gatewayIp, mtu, macAddress: mac } = network

  if (template.provisioner === 'cloud-init') {
    const defaultUser = template.default_user || 'vpscp'
    let passwordHash = null
    let initialPassword = null
    // Con clave SSH no se genera password: deja la VM sin login por contrasena,
    // que es lo deseable. Sin clave, hace falta alguna via de entrada.
    if (!sshPublicKey || forcePassword) {
      initialPassword = cloudInit.generateInitialPassword()
      passwordHash = await cloudInit.hashPassword(initialPassword)
    }

    const seedIsoPath = await cloudInit.generateSeedIso({
      vmName,
      destPath,
      userData: cloudInit.buildUserData({
        hostname: vmName,
        defaultUser,
        sshPublicKey,
        passwordHash
      }),
      metaData: cloudInit.buildMetaData({ instanceId: uuid, hostname: vmName }),
      networkConfig: cloudInit.buildNetworkConfig({ ipAddress, prefixLen, gatewayIp, mtu, macAddress: mac })
    })
    return { seedIsoPath, initialPassword, initialUser: defaultUser, notes: null }
  }

  if (template.provisioner === 'cloudbase-init') {
    const hostname = windowsHostname(vmName)
    const adminUser = template.default_user || 'Administrator'
    // En Windows siempre hay password: RDP no acepta login sin credencial.
    const initialPassword = cloudInit.generateWindowsPassword()

    const seedIsoPath = await cloudInit.generateSeedIso({
      vmName,
      destPath,
      userData: cloudInit.buildWindowsUserData({
        hostname, adminUser, password: initialPassword,
        ipAddress, prefixLen, gatewayIp, mtu, sshPublicKey
      }),
      metaData: cloudInit.buildMetaData({ instanceId: uuid, hostname }),
      // A proposito SIN network-config: el NetworkConfigPlugin de
      // cloudbase-init revienta con este direccionamiento (IP /32 con gateway
      // fuera de subred -> Windows error 87) y deja la VM con una APIPA
      // 169.254.x.x, es decir sin red. Sin datos de red el plugin no hace nada
      // y toda la configuracion queda en manos del script PowerShell del
      // user-data, que si sabe instalar la ruta on-link.
      networkConfig: null
    })
    return { seedIsoPath, initialPassword, initialUser: adminUser, notes: null }
  }

  return {
    seedIsoPath: null,
    initialPassword: null,
    initialUser: template.default_user || null,
    notes: `Plantilla con provisioner "${template.provisioner}": requiere configuracion manual post-alta (no se genero seed).`
  }
}

/**
 * Resuelve los recursos y la tarifa de una VM nueva.
 *
 * Con plan, los recursos salen del plan y el precio tambien. Sin plan (camino
 * de administrador), se toman los del pedido y el precio se arma con los
 * valores por unidad. En los dos casos la tarifa resultante se GUARDA en la VM:
 * a partir de ahi es suya y no cambia aunque cambie el catalogo.
 */
async function resolveSizingAndRate (body, bridgeMode, ownerId) {
  const settings = await billing.getSettings()

  let plan = null
  if (body.plan_id) {
    plan = await db('plans').where({ id: body.plan_id, enabled: true }).first()
    if (!plan) throw ApiError.notFound(`No existe el plan ${body.plan_id} (o esta deshabilitado)`)
    // Acá y no en la ruta, por lo mismo que el resto de las reglas de trial:
    // este es el unico punto por el que pasa la eleccion de plan en el alta.
    // Se pregunta por el DUEÑO, que es quien lo va a pagar.
    await trialAccounts.assertPuedeUsarPlan(ownerId, plan)
  }

  const sizing = plan
    ? { vcpus: plan.vcpus, memory_mb: plan.memory_mb, disk_gb: plan.disk_gb }
    : { vcpus: body.vcpus, memory_mb: body.memory_mb, disk_gb: body.disk_gb }

  const exempt = Boolean(body.billing_exempt)
  const hourlyRate = billing.rateFor({
    plan,
    vcpus: sizing.vcpus,
    memoryMb: sizing.memory_mb,
    diskGb: sizing.disk_gb,
    exempt
  }, settings)

  return { plan, sizing, hourlyRate, exempt }
}

async function createVm ({ ownerId, body, puedeExceptuar = false }) {
  // VM vacia: sin plantilla, sin SO y sin seed. La pide un administrador para
  // instalar a mano desde un ISO. `blank` es explicito y no se deduce de que
  // falte `template_id`, que podria ser un campo olvidado en el request.
  const enBlanco = Boolean(body.blank)
  const template = enBlanco
    ? null
    : await db('os_templates').where({ id: body.template_id, enabled: true }).first()
  if (!enBlanco && !template) {
    throw ApiError.notFound(`No existe la plantilla ${body.template_id} (o esta deshabilitada)`)
  }

  // El bridge se necesita antes de la transaccion porque la tarifa depende de
  // si la VM lleva IP publica dedicada.
  const bridgePreview = await resolveBridge(bridgeRequestFrom(body))
  const { plan, sizing, hourlyRate, exempt } = await resolveSizingAndRate(body, bridgePreview.mode, ownerId)

  // Los minimos de la plantilla se validan contra el tamano YA resuelto: con un
  // plan chico y una plantilla Windows, el error tiene que salir aca y nombrar
  // el plan, no fallar despues al copiar el disco.
  //
  // Una VM vacia no tiene minimos que exigir: no hay imagen que entrar. Los
  // pisos siguen siendo los del schema (>= 1 vCPU, >= 256 MB, >= 1 GB) y la
  // capacidad del host.
  if (template) {
    if (sizing.disk_gb < template.min_disk_gb) {
      throw ApiError.badRequest(plan
        ? `El plan "${plan.name}" da ${sizing.disk_gb} GB y esta plantilla necesita ${template.min_disk_gb} GB`
        : `disk_gb debe ser >= ${template.min_disk_gb} para esta plantilla`)
    }
    if (sizing.memory_mb < template.min_memory_mb) {
      throw ApiError.badRequest(plan
        ? `El plan "${plan.name}" da ${sizing.memory_mb} MB de RAM y esta plantilla necesita ${template.min_memory_mb} MB`
        : `memory_mb debe ser >= ${template.min_memory_mb} para esta plantilla`)
    }
  }

  body = { ...body, ...sizing }

  const uuid = crypto.randomUUID()
  const mac = await macAddress.generateUniqueMac()
  // `unknown` no es un placeholder: es el valor que la columna ya acepta desde
  // que existe la deteccion de SO, y es literalmente la verdad hasta que alguien
  // instale algo. `POST /vms/:id/detect-os` lo corrige solo cuando el guest
  // agent empieza a responder.
  const osFamily = template ? template.os_family : 'unknown'

  let vmId, bridge, privateIp
  // Si la publica salio por la excepcion del superadministrador. La ruta la
  // audita aparte, y solo cuando de verdad se uso.
  await db.transaction(async (trx) => {
    // Crear pide TRES condiciones, y son preguntas distintas: si el usuario
    // puede pagarlo (saldo para al menos una hora), si el host puede
    // sostenerlo (queda hierro libre) y si a esa cuenta le queda cupo. Ninguna
    // implica a las otras -- sobra saldo en un host lleno, y sobra host en una
    // cuenta vacia--, asi que van las tres.
    //
    // El orden no es casual: primero lo que es del usuario y se arregla desde su
    // lado, despues la capacidad, que no depende de el. Al reves, a quien no le
    // alcanza el saldo se le diria que el problema es el servidor.
    //
    // El cupo va antes que la capacidad por lo mismo: "llegaste al tope de tu
    // plan de prueba" es accionable --borra la que tenes, o carga creditos-- y "el
    // servidor esta lleno" no lo es. Un trial que choca con las dos tiene que leer
    // la suya, que ademas es la que probablemente causo la otra.
    await billing.assertCanAfford(ownerId, hourlyRate, trx)
    await trialAccounts.assertPuedeCrearVm(ownerId, trx)
    await hostCapacity.assertCabe(sizing, trx)

    bridge = await resolveBridge(bridgeRequestFrom(body), trx)

    // La direccion privada es LA direccion de la maquina: la que conoce el
    // huesped y la unica que existe. No hay publica que agregarle.
    privateIp = await privateIpAllocator.allocatePrivateIp(bridge, trx)

    // La marca de procedencia. Se relee en vez de sacarla de
    // `assertPuedeCrearVm` --que ya lo consulto-- para no ensuciarle el contrato
    // a un `assert` haciendole devolver datos: es una fila por id, dentro de una
    // transaccion que ya tiene tomado el candado de ese mismo usuario.
    //
    // Se decide ACA y una sola vez, al nacer. Preguntar por el dueño cada vez que
    // haga falta saberlo diria que es la cuenta HOY, y lo que importa despues es
    // de donde vino la VM: `salirDeTrial` es quien apaga la marca, al pagar.
    const dePrueba = await trialAccounts.esTrial(ownerId, trx)

    ;[vmId] = await trx('vms').insert({
      libvirt_uuid: uuid,
      name: body.name,
      owner_user_id: ownerId,
      created_by_trial: dePrueba,
      template_id: template ? template.id : null,
      os_family: osFamily,
      // Sin SO instalado no hay puerto de administracion al que conectarse:
      // publicar uno seria abrir un NAT hacia nada. Lo completa `detect-os`
      // cuando efectivamente haya algo escuchando.
      vcpus: body.vcpus,
      memory_mb: body.memory_mb,
      disk_gb: body.disk_gb,
      mac_address: mac,
      bridge: bridge.name,
      network_bridge_id: bridge.id,
      private_ip: privateIp || null,
      managed: true,
      // El XML de esta VM lo escribe el panel, asi que el panel puede
      // regenerarlo (cambiar el arranque, montar un ISO). Las VMs adoptadas del
      // host tienen `false` y quedan afuera: regenerarles el XML les borraria
      // todo lo que el generador no conoce.
      xml_gestionado_por_panel: true,
      last_known_state: 'provisioning',
      plan_id: plan ? plan.id : null,
      hourly_rate: hourlyRate,
      billing_exempt: exempt,
      // Empieza a devengar desde ahora. Si el alta falla despues de este punto
      // la VM se borra y con ella su `billed_until`, asi que no queda cobrando
      // algo que no existe.
      //
      // Hubo un intento de arrancar en NULL y poner el reloj recien al levantar
      // el dominio, para no cobrar el aprovisionamiento ni el arranque. NO
      // REINTENTARLO: cualquier ventana sin cargo al crear se cobra sola con
      // crear-usar-borrar en bucle, y no hay forma de reconciliarla -- basta
      // esperar a que venza para borrar gratis igual. El detalle esta en el
      // README, en "Se factura desde que la VM se crea".
      billed_until: trx.fn.now()
    })

  })

  const diskPath = diskImage.vmDiskPath(body.name)
  // Lo que se le escribe ADENTRO al huesped: la privada si la tiene, y la
  // publica solo en el modo legacy `dedicated_ip`, que es el unico donde vive
  // adentro. Antes esto podia ser la publica, o sea que pedir una
  // IP publica dejaba al huesped configurado con ella -- justo lo que el modelo
  // nuevo elimino, porque es lo que obligaba a reconfigurar la VM para poner o
  // sacar la publica.
  const ipAddress = privateIp
  const gatewayIp = guestNetwork.gatewayDelHuesped({ privateIp, gateway: null, bridgeGateway: bridge.gateway_ip })
  // /32 tambien en NAT, no el /24 de la subred del bridge. No es cosmetico: con
  // /24 dos VMs del mismo bridge son on-link entre si, el switch las conecta en
  // L2 y el paquete NUNCA pasa por el hook `forward` del host (y `br_netfilter`
  // tampoco esta cargado), asi que el firewall este-oeste de nftGenerator seria
  // decorativo. Con /32 + ruta on-link al gateway, todo lo que sale de la VM va
  // a la MAC del host, que lo rutea y ahi si lo filtra nftables.
  //
  // Es el mismo direccionamiento que ya usan las VMs con IP publica (su gateway
  // 10.0.0.3 tambien queda fuera del /32), asi que `cloudInit.gatewayInSubnet()`
  // detecta el caso solo y emite `on-link: true`; el script de PowerShell de
  // Windows hace lo propio con `New-NetRoute -NextHop 0.0.0.0`.
  //
  // La subred sigue siendo del HOST: `privateIpAllocator` reparte dentro del
  // /24 de `bridge.subnet_cidr`, que es quien conoce el rango.
  const prefixLen = 32
  // El MTU sale del bridge, no de la constante global: cada red puede tener el
  // suyo y el panel debe respetarlo (hoy los dos bridges estan en 1400 por el
  // tunel WireGuard, pero eso es un dato, no una regla del codigo).
  const mtu = bridge.mtu || config.infra.mtu

  let seedIsoPath = null
  let initialPassword = null
  let initialUser = null
  let provisioningNotes = null
  // 'inyectada' lo sabe el HOST (escribio la credencial en el disco); 'aplicada'
  // lo verifica despues el guest agent adentro del huesped. Son dos hechos
  // distintos y conviene no confundirlos.
  let credentialsStatus = null

  try {
    if (template) {
      await diskImage.cloneFromTemplate(template.image_path, diskPath)
      // La imagen cloud viene con el tamano de la plantilla; el disco del clon
      // tiene que reflejar lo que pidio el usuario. cloud-init/cloudbase-init
      // extienden la particion al arrancar.
      if (body.disk_gb) await diskImage.resizeDisk(diskPath, body.disk_gb).catch(() => {})

      const seed = await buildSeed({
        template, vmName: body.name, uuid, sshPublicKey: body.ssh_public_key,
        network: { ipAddress, prefixLen, gatewayIp, mtu, macAddress: mac }
      })
      seedIsoPath = seed.seedIsoPath
      initialPassword = seed.initialPassword
      initialUser = seed.initialUser
      provisioningNotes = seed.notes
    } else {
      // VM vacia: disco en blanco del tamano pedido y nada mas. No hay seed que
      // generar -- no hay sistema operativo que lo lea-- ni credencial inicial
      // que devolver: las va a poner quien instale.
      await diskImage.createBlankDisk(diskPath, body.disk_gb)
      provisioningNotes = 'VM vacia: se creo apagada y sin sistema operativo. Monta un ISO desde su ficha para instalar uno.'
    }

    // Windows: la credencial se escribe DIRECTO EN EL DISCO antes del primer
    // arranque, y no solo en el seed. Es lo unico que no depende de que
    // cloudbase-init corra a tiempo -- que es la falla que se repitio dos veces--
    // y ademas es lo unico que sobrevive a `capisp.dll`, que en los SKU cliente
    // deshabilita la cuenta Administrator en el `specialize` de cada clon.
    // Ver services/windowsFirstBoot.js. Va aca, con la VM todavia sin arrancar:
    // libguestfs necesita el lock de escritura del qcow2.
    if (osFamily === 'windows' && initialPassword) {
      const inyeccion = await windowsFirstBoot.injectCredentials(diskPath, {
        adminUser: initialUser, password: initialPassword
      })
      if (inyeccion.ok) {
        credentialsStatus = 'inyectada'
      } else {
        // No se aborta el alta: la VM ya esta creada y facturando, y queda el
        // respaldo por guest agent. Pero se deja constancia, que es justo lo que
        // faltaba antes.
        console.warn(`[windows-firstboot] ${body.name}: no se pudo inyectar la credencial -- ${inyeccion.detail}`)
      }
    }

    const xml = libvirtXml.buildDomainXml({
      name: body.name, uuid, vcpus: body.vcpus, memoryMb: body.memory_mb,
      diskPath, mac, bridge: bridge.name, osFamily,
      // Solo las VMs NAT se aislan en el bridge: es la mitad de lo que hace
      // aplicable el firewall entre VMs (la otra mitad es el /32 de arriba). Las
      // dedicadas no lo necesitan, su trafico ya pasa por el host.
      isolated: bridge.mode === 'nat_shared',
      seedIsoPath: seedIsoPath || undefined,
      // Solo a las vacias: son las unicas donde alguien va a instalar Windows a
      // mano, y sin los drivers virtio el instalador no ve el disco. A una VM
      // con plantilla la bandeja extra no le aporta nada.
      driversIsoPath: template ? null : await isoLibrary.driversIso()
    })
    await libvirtDomain.defineDomain(xml)

    // No se toca `hostRoute` aca: las 17 IPs del pool ya tienen su ruta /32
    // permanente via wg0.conf (PostUp), independiente de si estan asignadas a
    // una VM o libres. Agregar/quitar esa ruta es un evento de alta/baja de IP
    // del host, no de creacion/borrado de una VM particular.

    // Una VM vacia NO se enciende sola. Sin ISO montado arrancaria a un firmware
    // sin nada que bootear, reintentando en un bucle de "no bootable device", y
    // encima facturando. Queda apagada hasta que alguien le monte un instalador.
    if (template) {
      await libvirtDomain.startDomain(body.name)
    }

    await db('vms').where({ id: vmId }).update({
      last_known_state: template ? 'running' : 'shut off',
      state_synced_at: db.fn.now(),
      updated_at: db.fn.now()
    })

    // Windows: verificar por el guest agent que la red quedo realmente
    // aplicada, y corregirla si no. cloudbase-init demostro no ser confiable
    // para esto (ver services/windowsNetwork.js). En segundo plano: el alta no
    // debe esperar a que Windows termine de arrancar.
    if (osFamily === 'windows') {
      windowsNetwork.ensureNetworkInBackground(body.name, {
        ipAddress, prefixLen, gatewayIp, mtu, dnsServers: config.infra.dnsServers
      })

      // Y lo mismo con la contrasena, por el mismo motivo y por el mismo canal:
      // cuando el `UserDataPlugin` no corre, el `net user` del user-data tampoco,
      // y la contrasena que se le muestra al usuario mas abajo nunca existio en
      // el huesped. Sin esto el sintoma es "la clave del panel siempre da
      // incorrecta". Solo aca, en el alta: ver el encabezado de
      // services/windowsCredentials.js sobre por que NO va en cada arranque.
      if (initialPassword) {
        // El estado inicial dice lo que el HOST ya sabe: si la inyeccion offline
        // salio bien, `inyectada`; si no, `pendiente`, y todo queda en manos del
        // respaldo por guest agent. Sin esto la columna quedaria en NULL hasta el
        // veredicto -- hasta nueve minutos-- e indistinguible de "no aplica".
        await db('vms').where({ id: vmId }).update({
          windows_credentials_status: credentialsStatus || 'pendiente', updated_at: db.fn.now()
        })
        windowsCredentials.ensureCredentialsInBackground(body.name, {
          adminUser: initialUser, password: initialPassword
        }, { vmId })
      }
    }
  } catch (err) {
    await compensateCreate({ vmId, diskPath, seedIsoPath, name: body.name })
    throw ApiError.badRequest(`No se pudo aprovisionar la VM: ${err.message}`)
  }

  const row = await db('vms').where({ id: vmId }).first()
  return {
    row,
    initial_password: initialPassword,
    // El usuario sale de la plantilla, no de una constante: cada imagen cloud
    // trae el suyo (`vpscp` en las nuestras, `Administrator` en Windows).
    initial_user: initialUser,
    provisioning_notes: provisioningNotes,
    // El estado de la credencial NO se devuelve aca: ya viaja en la fila, y el
    // llamador vuelve a leerla con `loadVm` para armar la respuesta. Duplicarlo
    // seria una segunda fuente del mismo dato, que es como se desincronizan.
  }
}

/**
 * Reinstala la MISMA plantilla sobre una VM existente.
 *
 * ---------------------------------------------------------------------------
 * El orden ES el diseno
 * ---------------------------------------------------------------------------
 *
 * Todo lo que puede fallar -- imagen ausente o corrupta, disco lleno,
 * `cloud-localds` que no esta-- ocurre en la FASE NO DESTRUCTIVA, contra rutas
 * `.new`. Si algo se rompe ahi, se borran los temporales y la VM queda
 * intacta y arrancable. Recien cuando el disco y el seed nuevos estan
 * COMPLETOS se apaga el dominio y se intercambian los dos archivos con
 * `rename(2)`, que es atomico.
 *
 * El SEED se pone en su lugar ANTES que el disco, y no al reves. Si el proceso
 * muere entre los dos:
 *   - seed nuevo + disco viejo: el disco viejo ya consumio su `instance-id`, asi
 *     que cloud-init no reejecuta nada y la VM arranca como estaba. Dano cero.
 *   - disco nuevo + seed viejo: la VM se autoconfigura con la contrasena de la
 *     instalacion ANTERIOR, que ya nadie tiene. Queda inaccesible salvo por la consola.
 *
 * ---------------------------------------------------------------------------
 * Lo que NO se toca, y por que
 * ---------------------------------------------------------------------------
 *
 * La fila `vms` entera (id, nombre, MAC, `private_ip`, plan,
 * `hourly_rate`, `billed_until`, `libvirt_uuid`), `vm_port_forwards`,
 * las reglas de nftables y la ruta /32 del host. Como el
 * nombre, la MAC y las IPs se conservan, el ruleset sigue siendo correcto: no
 * hace falta `syncAllRules()`. Eso es lo que vuelve la reinstalacion barata --
 * y lo que la distingue de borrar y crear de nuevo, que pierde la IP publica.
 *
 * **No se llama `billing.settleVm`.** Lo hacen `deleteVm`, `editVm` y
 * `transferVm` porque en los tres la VM cambia de precio o de dueno y hay que
 * cerrar con las condiciones viejas. Aca no cambia ninguna de las dos cosas: el
 * ciclo de cobro sigue corriendo solo, y llamarlo dejaria un cargo agregado en
 * el libro mayor que despues nadie sabe de donde salio. Tampoco se toca
 * `billed_until`: ponerlo en NOW() regalaria hasta un minuto de consumo por
 * reinstalacion.
 *
 * El dominio se REDEFINE (`virsh define` sobre el mismo UUID es una
 * actualizacion, no un alta) en vez de hacer `undefine` + `define`: asi no hay
 * ninguna ventana en la que el dominio no exista, y de paso se normaliza el XML
 * -- por ejemplo el cdrom del seed, que una VM vieja podria no tener.
 */
/**
 * La red de una VM, tal como la necesitan quienes reconstruyen su XML.
 *
 * Se consulta aca y no se toma de la fila que traiga el llamador: `loadVm` hace
 * un join que agrega algunas de estas columnas y otro camino no, asi que
 * depender de la forma que venga es la clase de acoplamiento que falla el dia
 * que alguien invoca esto desde otro lado.
 */
async function cargarRedDeVm (vmId) {
  const net = await db('vms')
    .join('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .where('vms.id', vmId)
    .select(
      'network_bridges.name as bridge_name', 'network_bridges.mode as bridge_mode',
      'network_bridges.mtu as bridge_mtu', 'network_bridges.gateway_ip as bridge_gateway',
    ).first()
  if (!net) throw ApiError.badRequest('La VM no tiene un bridge de red asociado')
  return net
}

/**
 * Formatea una VM vacia: le deja el disco en blanco, como el dia que nacio.
 *
 * Es el equivalente de "reinstalar" para una maquina sin plantilla. No hay
 * imagen a la cual volver ni seed que regenerar, asi que no hay usuario ni
 * contraseña que devolver: lo que hay es un disco de N GB sin una particion
 * adentro, y despues alguien instala lo que quiera desde un ISO.
 *
 * El disco se borra y se vuelve a crear en vez de escribirle ceros: con qcow2
 * es instantaneo y ademas devuelve el espacio al host, que `dd if=/dev/zero`
 * haria justo al reves.
 */
async function formatBlankVm (vm) {
  if (vm.template_id) {
    throw ApiError.badRequest('Esta VM tiene plantilla de origen: lo que corresponde es reinstalarla, no formatearla')
  }

  await beginOp(vm.id, 'provisioning')

  try {
    const estado = await libvirtDomain.domainState(vm.name)
    if (estado === 'running') {
      const { stopped } = await libvirtDomain.shutdownDomain(vm.name, { waitMs: 20000 })
      if (!stopped) await libvirtDomain.destroyDomain(vm.name)
    }

    const diskPath = diskImage.vmDiskPath(vm.name)
    await diskImage.deleteDisk(diskPath)
    await diskImage.createBlankDisk(diskPath, vm.disk_gb)

    // El ISO montado se CONSERVA: quien formatea casi siempre lo hace para
    // volver a instalar, y expulsarle el instalador de la bandeja seria pedirle
    // que lo monte de nuevo para hacer lo que ya venia a hacer.
    const isoPath = vm.mounted_iso
      ? await isoLibrary.resolve(vm.mounted_iso).catch(() => null)
      : null
    await redefinirConIso(vm, isoPath)

    // Solo arranca sola si hay un instalador puesto. Sin ISO volveria al bucle
    // de "no bootable device", que es lo mismo que le pasa recien creada.
    if (isoPath) await libvirtDomain.startDomain(vm.name)

    await db('vms').where({ id: vm.id }).update({
      last_known_state: isoPath ? 'running' : 'shut off',
      state_synced_at: db.fn.now(),
      // Se borro el disco: lo que se hubiera detectado ahi ya no existe.
      os_family: 'unknown',
      os_name: null,
      os_detected_at: null,
      remote_port: null,
      updated_at: db.fn.now()
    })

    return { formatted: true, disk_gb: vm.disk_gb, booted_from_iso: Boolean(isoPath), mounted_iso: vm.mounted_iso }
  } catch (err) {
    // Que no quede en `provisioning` para siempre: sin esto, un fallo a mitad de
    // camino deja la VM con todas las acciones bloqueadas por
    // `assertSinOperacionEnCurso`.
    await db('vms').where({ id: vm.id }).update({ last_known_state: 'shut off', updated_at: db.fn.now() })
    throw err
  }
}

async function reinstallVm (vm, { sshPublicKey = null } = {}) {
  const template = await db('os_templates').where({ id: vm.template_id, enabled: true }).first()
  if (!template) throw ApiError.badRequest('La plantilla de esta VM ya no existe o esta deshabilitada')

  await fs.access(template.image_path).catch(() => {
    throw ApiError.badRequest(`La imagen de la plantilla no esta disponible (${template.image_path})`)
  })

  // Un overlay no puede ser mas chico que su backing file. Si el operador
  // republico la plantilla con un disco mas grande, esto explota en el
  // `qemu-img create` -- mejor decirlo antes y con un mensaje que se entienda.
  const virtualGb = await diskImage.diskSizeGb(template.image_path).catch(() => null)
  if (virtualGb != null && vm.disk_gb < virtualGb) {
    throw ApiError.badRequest(`Esta plantilla necesita al menos ${virtualGb} GB y la VM tiene ${vm.disk_gb} GB: agrandale el disco desde «Editar» y volve a intentar`)
  }
  if (vm.disk_gb < template.min_disk_gb) {
    throw ApiError.badRequest(`Esta plantilla necesita al menos ${template.min_disk_gb} GB de disco y la VM tiene ${vm.disk_gb} GB`)
  }
  if (vm.memory_mb < template.min_memory_mb) {
    throw ApiError.badRequest(`Esta plantilla necesita al menos ${template.min_memory_mb} MB de RAM y la VM tiene ${vm.memory_mb} MB`)
  }
  if (template.provisioner !== 'cloud-init' && template.provisioner !== 'cloudbase-init') {
    // Sin provisionador no hay seed que generar, y sin seed la VM arrancaria sin
    // credenciales ni red: seria entregar una maquina a la que nadie puede
    // entrar. Esas plantillas se configuran a mano y por eso no se reinstalan.
    throw ApiError.badRequest(`La plantilla "${template.name}" no lleva provisionador automatico: no se puede reinstalar desde el panel`)
  }

  const net = await cargarRedDeVm(vm.id)

  // Misma regla que en el alta: adentro del huesped va SIEMPRE la privada. La
  // publica vive en el host como DNAT y nunca se le escribe al huesped --
  // escribirsela lo deja sin red y de la peor manera (ver `shape()` en
  // routes/vms.js).
  const ipAddress = vm.private_ip || net.pool_ip
  if (!ipAddress) throw ApiError.badRequest('La VM no tiene ninguna direccion IP asignada')
  const prefixLen = vm.private_ip ? 32 : (net.prefix_len || 32)
  const gatewayIp = guestNetwork.gatewayDelHuesped({ privateIp: vm.private_ip, gateway: net.gateway, bridgeGateway: net.bridge_gateway })
  const mtu = net.mtu || net.bridge_mtu || config.infra.mtu

  const osFamily = template.os_family
  const diskPath = diskImage.vmDiskPath(vm.name)
  const tempDisk = diskImage.vmDiskTempPath(vm.name)
  const seedPath = cloudInit.seedIsoPathFor(vm.name)
  const tempSeed = cloudInit.seedIsoTempPathFor(vm.name)

  await beginOp(vm.id, 'provisioning')

  let initialPassword = null
  let initialUser = null
  let credentialsStatus = null

  // --- FASE NO DESTRUCTIVA: todo contra rutas .new -------------------------
  try {
    await diskImage.deleteDisk(tempDisk).catch(() => {})
    await cloudInit.deleteSeedIso(tempSeed).catch(() => {})

    await diskImage.cloneFromTemplate(template.image_path, tempDisk)
    // Sin `.catch(() => {})`, a diferencia del alta: aca estamos en la fase que
    // puede fallar limpio, y entregar 40 GB de los 300 que el cliente paga no es
    // un detalle que se pueda tragar en silencio.
    await diskImage.resizeDisk(tempDisk, vm.disk_gb)

    const seed = await buildSeed({
      template,
      vmName: vm.name,
      // `instance-id` nuevo: si repitiera el de la VM, cloud-init sobre un disco
      // recien clonado igual correria (no tiene estado), pero dejar el mismo id
      // en una maquina que es nueva por dentro es pedir una confusion futura.
      uuid: crypto.randomUUID(),
      sshPublicKey,
      forcePassword: true,
      destPath: tempSeed,
      network: { ipAddress, prefixLen, gatewayIp, mtu, macAddress: vm.mac_address }
    })
    initialPassword = seed.initialPassword
    initialUser = seed.initialUser

    if (osFamily === 'windows' && initialPassword) {
      const inyeccion = await windowsFirstBoot.injectCredentials(tempDisk, {
        adminUser: initialUser, password: initialPassword
      })
      if (inyeccion.ok) credentialsStatus = 'inyectada'
      else console.warn(`[windows-firstboot] ${vm.name}: no se pudo inyectar la credencial en la reinstalacion -- ${inyeccion.detail}`)
    }
  } catch (err) {
    await diskImage.deleteDisk(tempDisk).catch(() => {})
    await cloudInit.deleteSeedIso(tempSeed).catch(() => {})
    await db('vms').where({ id: vm.id }).update({ last_known_state: vm.last_known_state, updated_at: db.fn.now() })
    throw ApiError.badRequest(`No se pudo preparar la reinstalacion: ${err.message}`)
  }

  // --- FASE DESTRUCTIVA: a partir de aca el sistema viejo se pierde --------
  const estado = await libvirtDomain.domainState(vm.name).catch(() => null)
  if (estado === 'running') {
    // Corte duro y sin apagado ordenado: todos los datos se descartan tres pasos
    // mas abajo, asi que esperar diez segundos por un cierre limpio es gastar
    // tiempo a cambio de nada. Y el disco tiene que quedar libre ANTES del
    // rename, o QEMU se queda con el inode viejo.
    await libvirtDomain.destroyDomain(vm.name).catch(() => {})
  }

  await cloudInit.promoteSeedIso(tempSeed, seedPath)
  await diskImage.promoteDisk(tempDisk, diskPath)

  const xml = libvirtXml.buildDomainXml({
    name: vm.name, uuid: vm.libvirt_uuid, vcpus: vm.vcpus, memoryMb: vm.memory_mb,
    diskPath, mac: vm.mac_address, bridge: net.bridge_name, osFamily,
    isolated: net.bridge_mode === 'nat_shared',
    seedIsoPath: seedPath
  })
  await libvirtDomain.defineDomain(xml)
  await libvirtDomain.startDomain(vm.name)

  await db('vms').where({ id: vm.id }).update({
    last_known_state: 'running',
    state_synced_at: db.fn.now(),
    // El SO se vuelve a detectar: la familia no cambia (misma plantilla) pero el
    // nombre y la version si pueden, y el dato viejo quedaria mintiendo.
    os_detected_at: null,
    windows_credentials_status: osFamily === 'windows' ? (credentialsStatus || 'pendiente') : null,
    windows_credentials_detail: null,
    windows_credentials_at: null,
    updated_at: db.fn.now()
  })

  if (osFamily === 'windows') {
    windowsNetwork.ensureNetworkInBackground(vm.name, {
      ipAddress, prefixLen, gatewayIp, mtu, dnsServers: config.infra.dnsServers
    })
    if (initialPassword) {
      windowsCredentials.ensureCredentialsInBackground(vm.name, {
        adminUser: initialUser, password: initialPassword
      }, { vmId: vm.id })
    }
  }

  const row = await db('vms').where({ id: vm.id }).first()
  return { row, initial_password: initialPassword, initial_user: initialUser }
}

async function compensateCreate ({ vmId, diskPath, seedIsoPath, name }) {
  await libvirtDomain.undefineDomain(name).catch(() => {})
  await diskImage.deleteDisk(diskPath).catch(() => {})
  await cloudInit.deleteSeedIso(seedIsoPath).catch(() => {})
  // La ruta /32 de la IP (si habia) no se toca: es permanente a nivel pool, no de esta VM.

  await db.transaction(async (trx) => {
    await trx('vms').where({ id: vmId }).del()
  })
}

async function deleteVm (vm) {
  await beginOp(vm.id, 'deleting')

  // Cierre de cuenta ANTES de borrar la fila: si no, todo lo corrido desde el
  // ultimo ciclo de cobro se perderia y las ultimas horas de cada VM saldrian
  // gratis. El movimiento queda en el libro mayor con el nombre de la VM, que
  // por eso se guarda ahi como texto y no como FK.
  await billing.settleVm(vm.id).catch((err) => {
    console.warn(`[billing] no se pudo cerrar la cuenta de ${vm.name}: ${err.message}`)
  })

  const state = await libvirtDomain.domainState(vm.name)
  if (state === 'running') {
    const { stopped } = await libvirtDomain.shutdownDomain(vm.name, { waitMs: 10000 })
    if (!stopped) await libvirtDomain.destroyDomain(vm.name)
  }

  await libvirtDomain.undefineDomain(vm.name).catch(() => {})
  await diskImage.deleteDisk(diskImage.vmDiskPath(vm.name)).catch(() => {})

  const seedIsoPath = path.join(config.infra.seedIsoPath, `${vm.name}-seed.iso`)
  await cloudInit.deleteSeedIso(seedIsoPath).catch(() => {})

  // La direccion privada se suelta con `liberarPrivateIp` y no borrando la fila
  // a secas: esa funcion limpia conntrack ANTES de mandarla a enfriamiento, y en
  // un ciber que recicla maquinas cada quince minutos eso es lo unico que evita
  // que la sesion siguiente herede las conexiones de la anterior. Va FUERA de la
  // transaccion porque habla con el kernel, y no puede hacer fracasar un borrado
  // que ya destruyo el disco.
  await privateIpAllocator.liberarPrivateIp(vm.private_ip, { networkBridgeId: vm.network_bridge_id })
    .catch((err) => console.error(`[red] no se pudo enfriar ${vm.private_ip}: ${err.message}`))

  await db.transaction(async (trx) => {
    await trx('vms').where({ id: vm.id }).del()
  })

  await networkEngine.syncAllRules().catch(() => {})

}

/**
 * Resuelve a que tamaño y a que plan queda la VM despues del cambio.
 *
 * Tres caminos que se excluyen: elegir un plan del catalogo, poner los recursos
 * a mano (queda "a medida"), o no tocar nada. Devuelve tambien el plan, porque
 * de el sale el precio -- incluido el de la IP publica, que un plan puede fijar.
 */
async function resolveEditSizing (vm, patch) {
  if (patch.plan_id) {
    const plan = await db('plans').where({ id: patch.plan_id, enabled: true }).first()
    if (!plan) throw ApiError.notFound(`No existe el plan ${patch.plan_id} (o esta deshabilitado)`)
    // El mismo limite que en el alta, y sin esto el del alta no serviria de nada:
    // se crea la VM en el plan chico --que a un trial se le permite-- y se la
    // agranda enseguida al grande. Es GANAR el plan lo que se bloquea, no tenerlo:
    // una VM que ya esta en un plan vedado se puede seguir editando, igual que
    // pasa con la IP publica.
    await trialAccounts.assertPuedeUsarPlan(vm.owner_user_id, plan)
    // El qcow2 no se puede achicar sin arriesgar los datos del huesped -- habria
    // que reducir antes el sistema de archivos desde adentro, que el panel no
    // puede saber si se hizo. Se rechaza en vez de cobrar un plan que no se
    // entrega o de romper el disco.
    if (plan.disk_gb < vm.disk_gb) {
      throw ApiError.badRequest(
        `El plan "${plan.name}" da ${plan.disk_gb} GB de disco y la VM ya tiene ${vm.disk_gb} GB. ` +
        'El disco no se puede achicar: elegí un plan de igual o mayor tamaño.'
      )
    }
    return { plan, vcpus: plan.vcpus, memory_mb: plan.memory_mb, disk_gb: plan.disk_gb }
  }

  const aMedida = patch.vcpus !== undefined || patch.memory_mb !== undefined || patch.disk_gb !== undefined
  if (aMedida) {
    const next = {
      vcpus: patch.vcpus ?? vm.vcpus,
      memory_mb: patch.memory_mb ?? vm.memory_mb,
      disk_gb: patch.disk_gb ?? vm.disk_gb
    }
    if (next.disk_gb < vm.disk_gb) throw ApiError.badRequest('El disco no se puede achicar')
    // Poner los recursos a mano saca a la VM del catalogo: una vez que no
    // coinciden con los del plan, seguir mostrandola como ese plan seria mentir
    // sobre lo que paga.
    return { plan: null, ...next }
  }

  // Nada que cambiar de tamaño: se conserva el plan actual, que es el que fija
  // el precio de la IP publica si la VM la tiene o la va a tener.
  const plan = vm.plan_id ? await db('plans').where({ id: vm.plan_id }).first() : null
  return { plan, vcpus: vm.vcpus, memory_mb: vm.memory_mb, disk_gb: vm.disk_gb }
}

/**
 * Edita una VM: plan, recursos, red y nombre.
 *
 * **Siempre con la VM apagada.** Los cuatro cambios tocan cosas que no se pueden
 * mover en caliente sin dejar la VM en un estado incoherente: el disco, el
 * bridge de la interfaz, el nombre del dominio. Y en el caso de la red hay una
 * razon extra: la configuracion de adentro del huesped no se puede reescribir
 * mientras esta apagado, asi que se aplica al arrancar (ver `startVmAndReconcile`
 * en routes/vms.js). Una VM que arranca con la red vieja no tiene salida, pero
 * el guest agent va por virtio-serial y no la necesita.
 *
 * El orden importa: primero se liquida lo devengado con la tarifa VIEJA, porque
 * si no todo el tiempo corrido desde el ultimo ciclo se cobraria al precio nuevo.
 */
async function editVm (vm, patch, { puedeExceptuar = false } = {}) {
  // El estado se le pregunta a libvirt, no a `vm.last_known_state`: esa columna
  // es un cache que se quedaba viejo y dejaba la edicion bloqueada para siempre.
  // Ver el encabezado de `services/vmState.js`.
  if ((await vmState.estadoReal(vm)) !== 'shut off') {
    throw ApiError.conflict('La VM debe estar apagada para editarse')
  }

  const sizing = await resolveEditSizing(vm, patch)
  const settings = await billing.getSettings()
  const exempt = Boolean(vm.billing_exempt)

  const nextName = patch.name && patch.name !== vm.name ? patch.name : null
  if (nextName && await db('vms').where({ name: nextName }).first()) {
    throw ApiError.conflict(`Ya existe una VM llamada "${nextName}"`)
  }

  // Los minimos de la plantilla valen igual al editar: un plan chico sobre una
  // plantilla Windows tiene que fallar aca y nombrando el plan, no despues al
  // arrancar con un disco que no entra.
  const template = vm.template_id ? await db('os_templates').where({ id: vm.template_id }).first() : null
  if (template) {
    if (sizing.disk_gb < template.min_disk_gb) {
      throw ApiError.badRequest(`Esta plantilla necesita al menos ${template.min_disk_gb} GB de disco`)
    }
    if (sizing.memory_mb < template.min_memory_mb) {
      throw ApiError.badRequest(`Esta plantilla necesita al menos ${template.min_memory_mb} MB de RAM`)
    }
  }

  const nextRate = exempt
    ? 0
    : billing.rateFor({
      plan: sizing.plan,
      vcpus: sizing.vcpus,
      memoryMb: sizing.memory_mb,
      diskGb: sizing.disk_gb,
      exempt
    }, settings)

  await billing.settleVm(vm.id)
  if (nextRate > Number(vm.hourly_rate)) await billing.assertCanAfford(vm.owner_user_id, nextRate)

  // --- Base de datos, en una transaccion -------------------------------------
  await db.transaction(async (trx) => {
    // Al editar, lo que se controla contra el host es el DELTA y no el tamaño
    // final: los recursos que la VM ya tiene estan contados en la suma, y
    // volver a pedirlos los cobraria dos veces -- una VM de 8 vCPU a la que se
    // le agrega 1 seria rechazada por pedir 9 cuando en realidad pide 1.
    //
    // Achicar pasa siempre y sin caso especial: un delta negativo hace que el
    // disponible salga mayor y la comparacion se cumpla sola.
    await hostCapacity.assertCabe({
      vcpus: sizing.vcpus - vm.vcpus,
      memory_mb: sizing.memory_mb - vm.memory_mb,
      disk_gb: sizing.disk_gb - vm.disk_gb
    }, trx)


    await trx('vms').where({ id: vm.id }).update({
      vcpus: sizing.vcpus,
      memory_mb: sizing.memory_mb,
      disk_gb: sizing.disk_gb,
      plan_id: sizing.plan ? sizing.plan.id : null,
      hourly_rate: nextRate,
      ...(nextName ? { name: nextName } : {}),
      updated_at: trx.fn.now()
    })
  })

  // --- Hipervisor ------------------------------------------------------------
  // Despues de la transaccion: hablar con libvirt adentro de una transaccion de
  // base la mantendria abierta durante segundos, y un fallo aca no se revierte
  // solo de todas formas.
  const oldName = vm.name
  const finalName = nextName || oldName

  if (sizing.disk_gb !== vm.disk_gb) await diskImage.resizeDisk(diskImage.vmDiskPath(oldName), sizing.disk_gb)
  if (sizing.vcpus !== vm.vcpus) await libvirtDomain.setVcpus(oldName, sizing.vcpus)
  if (sizing.memory_mb !== vm.memory_mb) await libvirtDomain.setMemory(oldName, sizing.memory_mb)

  // Ya no se reemplaza la interfaz al poner o sacar la IP publica: la VM se
  // queda en su bridge con su privada y lo unico que cambia son reglas del host.
  // Es lo que hace que la operacion sea instantanea, no toque al huesped y no
  // invalide los `.conf` de la VPN.

  if (nextName) {
    const oldDisk = diskImage.vmDiskPath(oldName)
    const newDisk = diskImage.vmDiskPath(nextName)
    await fs.rename(oldDisk, newDisk).catch(() => {})
    const oldSeed = cloudInit.seedIsoPathFor(oldName)
    const newSeed = cloudInit.seedIsoPathFor(nextName)
    await fs.rename(oldSeed, newSeed).catch(() => {})
    await libvirtDomain.renameDomain(oldName, nextName, [
      { from: oldDisk, to: newDisk },
      { from: oldSeed, to: newSeed }
    ])
  }

  const notes = null

  return {
    row: await db('vms').where({ id: vm.id }).first(),
    renamed_from: nextName ? oldName : null,
    name: finalName,
    notes
  }
}

async function transferVm (vm, toUserId) {
  // Lo devengado hasta ahora es del dueño VIEJO. Sin este corte, el proximo
  // ciclo le cobraria al nuevo dueño horas que la VM paso en manos del anterior.
  await billing.settleVm(vm.id)

  await db.transaction(async (trx) => {
    await billing.assertCanAfford(toUserId, Number(vm.hourly_rate), trx)

    // La puerta de atras del tope del alta. Transferir no crea una VM, pero le
    // suma una a la cuenta que la recibe, que para el cupo es lo mismo: sin esto
    // se le pueden dar tres a un trial creandolas desde otra cuenta y pasandoselas.
    // Se pregunta por quien la RECIBE, igual que el `assertCanAfford` de arriba.
    await trialAccounts.assertPuedeCrearVm(toUserId, trx)

    await trx('vms').where({ id: vm.id }).update({ owner_user_id: toUserId, updated_at: trx.fn.now() })

  })

  // El firewall tiene que reflejar esa baja ya, no en el proximo reconcile. Va
  // fuera de la transaccion -- escribe en el kernel, no en la base -- y no debe
  // hacer fracasar una transferencia ya cometida: si falla, el reconcile
  // periodico lo corrige.
  await networkEngine.syncAllRules().catch((err) =>
    console.error(`[network] no se pudo reconciliar el firewall tras transferir la VM ${vm.id}: ${err.message}`)
  )

  return db('vms').where({ id: vm.id }).first()
}

/* --- ISO de arranque -------------------------------------------------------
 *
 * Montar y expulsar reconstruyen el XML ENTERO desde la fila de `vms`, igual que
 * `reinstallVm`. Es la unica forma segura sin un parser: parchear el `dumpxml`
 * con reemplazo de texto es fragil, y agregar una dependencia de XML para mover
 * un numero no se justifica.
 *
 * Por eso solo se permite sobre VMs con `xml_gestionado_por_panel`: si el XML lo
 * escribio otro, regenerarlo le borra todo lo que este generador no conoce.
 */

/**
 * Apaga y vuelve a encender de verdad.
 *
 * NO usa `virsh reboot`: eso es un reset ACPI adentro del MISMO proceso QEMU, y
 * ese proceso ya tiene su configuracion cargada en memoria -- no relee el XML
 * que se acaba de redefinir. Solo un proceso nuevo (`destroy`/`shutdown` y
 * despues `start`) arranca con la configuracion nueva. Es la trampa de todo
 * esto: con `reboot` la operacion parece funcionar y no cambia nada.
 */
async function hardCycle (vmId, name) {
  const estado = await libvirtDomain.domainState(name)
  if (estado === 'running') {
    const { stopped } = await libvirtDomain.shutdownDomain(name, { waitMs: 20000 })
    if (!stopped) await libvirtDomain.destroyDomain(name)
  }
  await libvirtDomain.startDomain(name)

  // Se refleja en la base en el acto: la respuesta del endpoint sale de la fila,
  // y sin esto la pantalla mostraria «apagada» sobre una VM que acaba de
  // encenderse -- hasta el proximo refresco, que la corrige sola pero tarde.
  await db('vms').where({ id: vmId }).update({
    last_known_state: 'running',
    state_synced_at: db.fn.now(),
    updated_at: db.fn.now()
  })
}

/** Rearma el XML de una VM con el ISO que corresponda (o sin ninguno). */
async function redefinirConIso (vm, isoPath) {
  const net = await cargarRedDeVm(vm.id)
  const diskPath = diskImage.vmDiskPath(vm.name)

  // El seed de cloud-init se conserva solo si el archivo sigue estando: es lo
  // que ya tenia el dominio, y referenciar un archivo borrado impide que QEMU
  // arranque. Una VM vacia nunca tuvo uno.
  let seedIsoPath
  if (vm.template_id) {
    const candidato = cloudInit.seedIsoPathFor(vm.name)
    seedIsoPath = await fs.access(candidato).then(() => candidato).catch(() => undefined)
  }

  const xml = libvirtXml.buildDomainXml({
    name: vm.name,
    uuid: vm.libvirt_uuid,
    vcpus: vm.vcpus,
    memoryMb: vm.memory_mb,
    diskPath,
    mac: vm.mac_address,
    bridge: net.bridge_name,
    isolated: net.bridge_mode === 'nat_shared',
    osFamily: vm.os_family === 'windows' ? 'windows' : 'linux',
    seedIsoPath,
    installIsoPath: isoPath,
    driversIsoPath: vm.template_id ? null : await isoLibrary.driversIso(),
    // El kit sobrevive a cualquier redefinicion mientras la fila lo tenga
    // puesto: montar o expulsar un ISO no puede llevarselo sin que nadie lo
    // pida, o el comando que el panel dice que hay que correr apuntaria a un CD
    // que ya no esta.
    kitIsoPath: vm.kit_iso_path || null
  })
  await libvirtDomain.defineDomain(xml)
}

/**
 * Monta un ISO como medio de arranque prioritario.
 *
 * El medio se inserta ademas EN CALIENTE cuando la VM esta corriendo, para que
 * el huesped lo vea sin reiniciar (util para instalar drivers desde adentro de
 * un Windows ya andando). Arrancar DE el si exige el ciclo de encendido: un
 * sistema ya arrancado no puede cambiar de donde arranco.
 */
async function mountIso (vm, isoFilename, { restartNow = false } = {}) {
  const isoPath = await isoLibrary.resolve(isoFilename)

  await redefinirConIso(vm, isoPath)
  await db('vms').where({ id: vm.id }).update({ mounted_iso: isoFilename, updated_at: db.fn.now() })

  // `hot_applied` se DEVUELVE en vez de solo loguearse: si el cambio no entro en
  // la VM viva, la base dice un ISO y la maquina esta corriendo otro. Callarlo
  // deja al usuario mirando un nombre que no es el que su VM tiene puesto.
  let hotApplied = null
  const corriendo = (await libvirtDomain.domainState(vm.name)) === 'running'
  if (corriendo) {
    hotApplied = await libvirtDomain.insertMedia(vm.name, isoPath).then(() => true).catch((err) => {
      console.warn(`[iso] ${vm.name}: no se pudo cambiar el medio en caliente -- ${err.message}`)
      return false
    })
  }

  if (restartNow) await hardCycle(vm.id, vm.name)
  return { mounted_iso: isoFilename, restarted: Boolean(restartNow), hot_applied: hotApplied }
}

/** Expulsa el ISO y devuelve la prioridad de arranque al disco interno. */
async function ejectIso (vm, { restartNow = false } = {}) {
  await redefinirConIso(vm, null)
  await db('vms').where({ id: vm.id }).update({ mounted_iso: null, updated_at: db.fn.now() })

  let hotApplied = null
  const corriendo = (await libvirtDomain.domainState(vm.name)) === 'running'
  if (corriendo) {
    // Expulsar puede fallar legitimamente: si el huesped tiene el CD montado,
    // mantiene la bandeja trabada. No se fuerza -- sacarle el sistema de archivos
    // de abajo a un proceso que esta leyendo es peor que no expulsar.
    hotApplied = await libvirtDomain.ejectMedia(vm.name).then(() => true).catch((err) => {
      console.warn(`[iso] ${vm.name}: no se pudo expulsar el medio en caliente -- ${err.message}`)
      return false
    })
  }

  if (restartNow) await hardCycle(vm.id, vm.name)
  return { mounted_iso: null, restarted: Boolean(restartNow), hot_applied: hotApplied }
}

/* --- Migracion del modelo viejo (dedicated_ip) a NAT compartida ------------
 *
 * En el modelo viejo la IP publica esta configurada ADENTRO del huesped, asi que
 * sacarla no es cambiar reglas del host: hay que reconfigurarle la red al
 * sistema operativo invitado. Por eso esto no entra en el lote automatico y
 * tiene su propio camino, con la VM apagada y con instrucciones para terminar
 * por consola.
 *
 * El XML se toca con `update-device` -- solo la interfaz -- y no regenerandolo:
 * estas VMs suelen ser adoptadas del host y tienen configuracion que el
 * generador del panel no conoce.
 */

/**
 * Le monta a la VM el kit de aprovisionamiento y la enciende.
 *
 * Es el paso que convierte "una VM con un sistema instalado" en "una VM que
 * puede ser plantilla". Lo que falta adentro -- cloud-init o cloudbase-init, el
 * guest agent, los drivers virtio-- lo instala un script que viaja en el CD; ver
 * `services/templateKit.js` para el porque de cada pieza.
 *
 * Devuelve el comando a correr adentro. No se dispara solo a proposito: el canal
 * que lo dispararia -el guest agent- es justamente una de las cosas que el kit
 * instala, asi que en la VM donde hace falta no esta.
 */
async function prepareForTemplate (vm) {
  const familia = vm.os_family === 'windows' ? 'windows' : 'linux'

  // Se regenera siempre en vez de reusar el de un intento anterior: el payload
  // del repo pudo cambiar entre uno y otro, y un kit viejo es justamente el tipo
  // de cosa que nadie sospecha cuando la plantilla sale mal.
  await templateKit.deleteKitIso(templateKit.kitIsoPathFor(vm.name)).catch(() => {})
  const kitPath = await templateKit.buildKitIso(vm.name, familia)

  await db('vms').where({ id: vm.id }).update({ kit_iso_path: kitPath, updated_at: db.fn.now() })

  // Se redefine con la fila YA actualizada: `redefinirConIso` lee `kit_iso_path`
  // de la VM que recibe, y con la copia vieja el cdrom no entraria en el XML.
  const isoPath = vm.mounted_iso ? await isoLibrary.resolve(vm.mounted_iso).catch(() => null) : null
  await redefinirConIso({ ...vm, kit_iso_path: kitPath }, isoPath)

  const estado = await libvirtDomain.domainState(vm.name).catch(() => null)
  if (estado !== 'running') {
    await libvirtDomain.startDomain(vm.name)
    await db('vms').where({ id: vm.id }).update({
      last_known_state: 'running', state_synced_at: db.fn.now(), updated_at: db.fn.now()
    })
  }

  return {
    kit_iso_path: kitPath,
    os_family: familia,
    comando: templateKit.comandoDe(familia),
    // El apagado ES la señal: `setup.ps1` cierra con `sysprep /generalize
    // /shutdown` y el `setup.sh` de Linux con `poweroff`.
    ya_estaba_encendida: estado === 'running'
  }
}

/**
 * Regenera el XML de una VM con el generador ACTUAL, conservando el ISO y el
 * kit que tenga puestos.
 *
 * Existe porque el XML de un dominio se escribe una vez, al crearlo, y despues
 * queda congelado: cambiar `libvirtXml.js` no toca ninguna VM que ya exista. Sin
 * esto, cada cambio del generador obliga a borrar y recrear las maquinas, o a
 * editarlas a mano con `virsh edit`.
 *
 * El cambio entra en el PROXIMO ARRANQUE. libvirt acepta la definicion nueva con
 * el dominio encendido, pero el que esta corriendo sigue siendo el viejo: los
 * dispositivos se le pasan a QEMU al arrancar. Por eso quien llama a esto tiene
 * que decidir aparte si reinicia.
 */
async function redefinirDominio (vm) {
  const isoPath = vm.mounted_iso ? await isoLibrary.resolve(vm.mounted_iso).catch(() => null) : null
  await redefinirConIso(vm, isoPath)
  return { name: vm.name, mounted_iso: vm.mounted_iso || null, kit_iso_path: vm.kit_iso_path || null }
}

/** Saca el kit de la VM y borra su ISO. Se llama al publicar. */
async function clearTemplateKit (vm) {
  if (!vm.kit_iso_path) return
  await templateKit.deleteKitIso(vm.kit_iso_path).catch(() => {})
  await db('vms').where({ id: vm.id }).update({ kit_iso_path: null, updated_at: db.fn.now() })
  const isoPath = vm.mounted_iso ? await isoLibrary.resolve(vm.mounted_iso).catch(() => null) : null
  await redefinirConIso({ ...vm, kit_iso_path: null }, isoPath).catch((err) => {
    console.warn(`[plantilla] ${vm.name}: no se pudo sacar el kit del XML -- ${err.message}`)
  })
}

module.exports = {
  createVm, reinstallVm, deleteVm, editVm, transferVm,
  beginOp, windowsHostname,
  mountIso, ejectIso, hardCycle, formatBlankVm,
  prepareForTemplate, clearTemplateKit, redefinirDominio
}
