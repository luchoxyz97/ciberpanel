'use strict'

const path = require('node:path')
const fsp = require('node:fs/promises')
const { WebSocketServer } = require('ws')
const app = require('./app')
const config = require('./config')
const db = require('./db/knex')
const consoleTickets = require('./services/consoleTickets')
const userContext = require('./services/userContext')
const tokens = require('./services/tokens')
const spiceProxy = require('./services/spiceProxy')
const libvirtDomain = require('./services/libvirtDomain')
const networkEngine = require('./services/networkEngine')
const mailer = require('./services/mailer')
const mailQueue = require('./services/mailQueue')
const authTokens = require('./services/authTokens')
const vmProvisioning = require('./services/vmProvisioning')
const vmAutostart = require('./services/vmAutostart')
const privateIpAllocator = require('./services/privateIpAllocator')
const sesiones = require('./services/sesiones')
const vencimientoDeVms = require('./services/vencimientoDeVms')
const templateBuild = require('./services/templateBuild')
const audit = require('./middleware/audit')
const payments = require('./routes/payments')

const server = app.listen(config.server.port, config.server.bindAddr, () => {
  console.log(`[cibercp] API escuchando en http://${config.server.bindAddr}:${config.server.port} (${config.env})`)
})

/**
 * Destraba las VMs que quedaron con una operacion del panel a medio camino.
 *
 * `beginOp` marca la fila como `provisioning` o `deleting` para que no se pisen
 * dos operaciones sobre la misma VM. Si el proceso muere entre esa marca y el
 * update final -- un reinicio del backend, un OOM, un deploy a destiempo-- la
 * fila queda marcada PARA SIEMPRE, y desde ahi la VM no se puede borrar, ni
 * editar, ni reinstalar, ni encender: todos los caminos chocan con un 409 que
 * dice "hay una operacion en curso" sobre una operacion que ya no existe.
 *
 * El alta no sufria esto porque su compensacion borra la fila entera. La
 * reinstalacion y el reseteo de contraseña si, porque la VM sobrevive.
 *
 * Se corre UNA vez al arrancar y solo sobre lo que lleva mas de 15 minutos
 * marcado: una operacion normal tarda segundos, y el margen evita pisar algo que
 * de verdad este corriendo en otro proceso. El estado se toma de libvirt, que es
 * la unica fuente que sabe la verdad.
 */
async function destrabarOperacionesColgadas () {
  const trabadas = await db('vms')
    .whereIn('last_known_state', ['provisioning', 'deleting'])
    .where('updated_at', '<', db.raw('NOW() - INTERVAL 15 MINUTE'))
    .select('id', 'name')

  for (const vm of trabadas) {
    const real = await libvirtDomain.domainState(vm.name).catch(() => null)
    await db('vms').where({ id: vm.id }).update({
      last_known_state: real || 'shut off',
      state_synced_at: db.fn.now(),
      updated_at: db.fn.now()
    })
    console.warn(`[vm] ${vm.name} habia quedado trabada en una operacion a medio terminar: se restauro a "${real || 'shut off'}"`)
  }
}

destrabarOperacionesColgadas().catch((err) =>
  console.error(`[vm] no se pudieron destrabar las operaciones colgadas: ${err.message}`))

/**
 * Lo mismo, para los armados de plantilla.
 *
 * Un `qemu-img convert` de 12 GB tarda minutos, y el proceso que lo sigue es
 * este. Si el backend se reinicia en el medio -- un deploy, un `systemctl
 * restart`-- el hijo muere con el y la fila queda en `convirtiendo` para
 * siempre. Eso no solo miente en la pantalla: bloquea TODAS las publicaciones
 * siguientes, porque el preflight rechaza cuando hay una activa.
 *
 * No hay margen de 15 minutos como en las VMs: aca no puede haber otro proceso
 * trabajando: el trabajo corre DENTRO de este backend, asi que si el backend
 * acaba de arrancar, no hay ninguno vivo. Y se borra el `.parcial`, que son
 * gigabytes de un archivo que ya no le sirve a nadie.
 */
async function destrabarArmadosColgados () {
  const colgados = await db('template_builds')
    .whereNotIn('state', ['listo', 'error'])
    .select('id', 'state', 'image_path')

  for (const build of colgados) {
    await db('template_builds').where({ id: build.id }).update({
      state: 'error',
      error: `El backend se reinició mientras el armado estaba en "${build.state}"`,
      finished_at: db.fn.now()
    })
    console.warn(`[plantilla] el armado ${build.id} quedó a medio camino en "${build.state}": se marcó como fallido`)
  }

  // Los `.parcial` se barren por directorio y no por fila: si el proceso murio
  // antes de escribir `image_path`, la fila no sabe que archivo dejo.
  const dir = config.infra.templatesPath
  const restos = await fsp.readdir(dir).catch(() => [])
  for (const archivo of restos.filter((f) => f.endsWith('.parcial'))) {
    await fsp.unlink(path.join(dir, archivo)).catch(() => {})
    console.warn(`[plantilla] se borró el resto de un armado interrumpido: ${archivo}`)
  }
}

destrabarArmadosColgados().catch((err) =>
  console.error(`[plantilla] no se pudieron destrabar los armados colgados: ${err.message}`))

/**
 * Vigilante de los armados desatendidos de Windows.
 *
 * Windows Setup no reporta progreso hacia afuera, asi que no hay nada que
 * sondear adentro del huesped. Lo que si hay es un final inequivoco: `setup.ps1`
 * cierra con `sysprep /generalize /shutdown`, o sea que **el apagado del dominio
 * ES la señal** -- la misma que `templates/README.md` le indica mirar al
 * operador hoy--. Cuando llega, el build encadena solo con la publicacion.
 *
 * `setTimeout` encadenado y no `setInterval`, por el mismo motivo que el ciclo
 * de cobro y el barrido de prueba: la pasada que detecta el apagado NO vuelve
 * enseguida -- se queda adentro de `qemu-img convert`, que son minutos--, y con
 * `setInterval` la siguiente entraria a publicar el mismo build otra vez.
 *
 * Un minuto de intervalo: contra una instalacion de cuarenta minutos, esperar
 * hasta sesenta segundos de mas para arrancar la publicacion no se nota, y
 * sondear mas seguido es despertar al proceso para preguntar por algo que casi
 * nunca cambio.
 */
const BUILD_WATCH_MS = 60_000
let buildWatchTimer = null

async function runBuildWatch () {
  try {
    const avanzados = await templateBuild.vigilarBuilds()
    if (avanzados) console.log(`[plantilla] ${avanzados} armado(s) avanzaron de fase`)
  } catch (err) {
    console.error(`[plantilla] el vigilante de armados fallo: ${err.message}`)
  } finally {
    buildWatchTimer = setTimeout(runBuildWatch, BUILD_WATCH_MS)
  }
}

buildWatchTimer = setTimeout(runBuildWatch, BUILD_WATCH_MS)

// Que las VMs encendidas vuelvan solas si se reinicia el host. Solo agrega la
// bandera, nunca la saca: el porque esta en `services/vmAutostart.js`.
vmAutostart.reconciliarAlArrancar().catch((err) =>
  console.error(`[autostart] no se pudo reconciliar el arranque automatico: ${err.message}`))

/**
 * Reconcilia el firewall contra la base cada `network.reconcileIntervalMs`.
 *
 * El intervalo ya estaba en la configuracion y el runbook lo daba por existente
 * -- "dura hasta el proximo syncAllRules(): cualquier cambio de red desde el
 * panel, o el reconcile periodico"-- pero nadie lo agendaba. La consecuencia
 * practica: un `nft flush chain` de emergencia se quedaba puesto hasta que
 * alguien tocara la red desde el panel, que puede ser nunca.
 *
 * De paso comprueba el aislamiento de puerto de las VMs NAT. Ese atributo es lo
 * que hace REAL al firewall entre VMs (ver docs/runbook-network.md) y vive en el
 * XML del dominio: un `virsh edit` a mano puede sacarlo sin que nada avise y el
 * filtrado se volveria evadible en silencio. Se AVISA, no se corrige solo:
 * reescribir el XML de una VM por decision propia es peor que el problema.
 */
let networkTimer = null

async function runNetworkReconcile () {
  try {
    await networkEngine.syncAllRules()
    for (const aviso of await networkEngine.auditIsolation()) console.warn(`[network] ${aviso}`)
  } catch (err) {
    console.error(`[network] el reconcile periodico fallo: ${err.message}`)
  }

  networkTimer = setTimeout(runNetworkReconcile, config.network.reconcileIntervalMs)
}

if (config.network.reconcileIntervalMs > 0) {
  networkTimer = setTimeout(runNetworkReconcile, config.network.reconcileIntervalMs)
}

/**
 * Consola de VM (`/ws/console/:id`): fuera de Express a proposito,
 * el upgrade de WebSocket no pasa por el pipeline HTTP normal. La
 * autenticacion es el ticket de un solo uso (no el JWT, que no viaja bien en
 * una URL de WS) emitido por `POST /vms/:id/console/ticket`.
 *
 * Como el pipeline de Express no corre aca, TODO lo que ese pipeline garantiza
 * hay que garantizarlo a mano: que el usuario del ticket siga existiendo, siga
 * activo y siga teniendo acceso a esa VM. Antes no se verificaba nada de eso
 * -- el claim ni siquiera decia de quien era-- asi que una cuenta suspendida
 * seguia entrando con un ticket emitido segundos antes.
 */
const wss = new WebSocketServer({ noServer: true })

/** El equivalente de `assertVmAccess` para el canje del ticket. */
async function claimAllowed (claim) {
  const user = await userContext.loadUserWithPermissions(claim.userId)
  if (!user || user.status !== 'active') return false

  const vm = await db('vms').where({ id: claim.vmId }).select('owner_user_id').first()
  if (!vm) return false

  if (user.permissions.includes('console.all')) return true
  return user.permissions.includes('console.own') && vm.owner_user_id === user.id
}

server.on('upgrade', (req, socket, head) => {
  let url
  try {
    url = new URL(req.url, 'http://internal')
  } catch {
    socket.destroy()
    return
  }

  const match = url.pathname.match(/^\/ws\/(console)\/(\d+)$/)
  if (!match) {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n')
    socket.destroy()
    return
  }

  const [, kind, vmIdRaw] = match
  const claim = consoleTickets.consume(url.searchParams.get('ticket'))
  if (!claim || claim.kind !== kind || claim.vmId !== Number(vmIdRaw)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
    socket.destroy()
    return
  }

  // El ticket dura un minuto y la consola grafica lo canjea varias veces -- una
  // por canal de SPICE --. En esa ventana la cuenta pudo quedar suspendida o la
  // VM pudo cambiar de dueno, asi que se revalida contra la base EN CADA canje y
  // no solo en el primero. Es lo que sostiene la seguridad ahora que el ticket
  // dejo de ser de un solo uso.
  claimAllowed(claim).then((permitido) => {
    if (!permitido) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, claim)
    })
  }).catch(() => {
    socket.write('HTTP/1.1 500 Internal Server Error\r\n\r\n')
    socket.destroy()
  })
})

wss.on('connection', (ws, claim) => {
  // De quien es esta consola. Es lo que permite cortarla cuando lo suspenden.
  ws.cibercpUserId = claim.userId
  ws.cibercpAlive = true
  ws.on('pong', () => { ws.cibercpAlive = true })

  // Una sola clase de consola: la grafica. Habia una segunda --- la terminal
  // serie sobre el pty del dominio --- y se fue con el ciber: para un cliente
  // que viene a usar un escritorio, una terminal en negro no es un rescate, es
  // una pantalla que no entiende. Y para administrar estan `virsh console` y
  // virt-manager, que no dependen de que el panel este vivo.
  spiceProxy.attach(ws, claim.vmId).catch(() => ws.close(1011, 'Error interno de la consola'))
})

/**
 * Barrido de consolas abiertas. Hace dos cosas que no se hacian:
 *
 * 1. **Latido.** Sin ping/pong, un cliente que desaparece sin cerrar (se corto
 *    el wifi, se cerro la laptop) dejaba el socket, el `virsh` y el pty colgados
 *    hasta que nginx cortara por su `proxy_read_timeout` de una hora -- y mirar
 *    una consola grafica sin tocar nada no genera trafico, asi que ese timeout
 *    tampoco era confiable.
 *
 * 2. **Corte por suspension.** Una consola abierta no vuelve a pasar nunca por
 *    el middleware de autenticacion: suspender a alguien le cortaba la API pero
 *    lo dejaba mirando -- y usando-- la pantalla de la VM indefinidamente. Una
 *    sola consulta por barrido para todos los usuarios conectados.
 */
const CONSOLE_SWEEP_MS = 30_000

/**
 * Poda diaria de refresh tokens vencidos o revocados.
 *
 * Es la unica tabla del panel que crecia sin techo: la rotacion inserta una fila
 * cada quince minutos por pestana abierta y nada las borraba nunca. El primer
 * barrido se demora un minuto para no competir con el arranque.
 */
const TOKEN_PRUNE_MS = 24 * 60 * 60_000

async function runTokenPrune () {
  try {
    const borrados = await tokens.pruneExpired()
    if (borrados) console.log(`[tokens] ${borrados} refresh token(s) vencidos borrados`)
  } catch (err) {
    console.error(`[tokens] la poda fallo: ${err.message}`)
  }

  // Los tokens de correo y la cola se podan por el MISMO camino y no con timers
  // propios: son las tres tablas que crecen sin techo por su cuenta, corren con
  // la misma frecuencia y ninguna es urgente. Tres `setInterval` para lo mismo
  // son tres lugares donde acordarse de limpiar en el `shutdown`.
  try {
    const borrados = await authTokens.pruneExpired()
    if (borrados) console.log(`[auth] ${borrados} token(s) de correo vencidos borrados`)
  } catch (err) {
    console.error(`[auth] la poda de tokens de correo fallo: ${err.message}`)
  }

  try {
    const { enviados, terminados } = await mailQueue.pruneOld()
    if (enviados || terminados) console.log(`[mail] poda de la cola: ${enviados} enviados, ${terminados} terminados`)
  } catch (err) {
    console.error(`[mail] la poda de la cola fallo: ${err.message}`)
  }
}

setTimeout(runTokenPrune, 60_000).unref()
const tokenPruneTimer = setInterval(runTokenPrune, TOKEN_PRUNE_MS)
tokenPruneTimer.unref()

/**
 * Barrido de checkouts abandonados.
 *
 * Es la cuarta tabla que crecia con filas que no se resolvian solas, pero el
 * problema no era el tamano sino la mentira: un pago abandonado quedaba
 * `pending` para siempre y el usuario veia "pendiente" en su historial meses
 * despues, sobre algo que ya no podia pagar.
 *
 * No va con la poda de arriba aunque las dos sean lentas: aquella BORRA filas
 * propias, esta le PREGUNTA A UN TERCERO por cada una y puede acreditar dinero
 * si encuentra un pago cuyo aviso se perdio. Meterla ahi la escondia adentro de
 * algo que se lee como limpieza.
 *
 * Se demora un minuto igual que la poda, para no competir con el arranque.
 */
async function runPaymentSweep () {
  try {
    await payments.barrerPendientes()
  } catch (err) {
    console.error(`[payments] el barrido de pendientes fallo: ${err.message}`)
  }
}

setTimeout(runPaymentSweep, 60_000).unref()
const paymentSweepTimer = setInterval(runPaymentSweep, config.payments.sweepIntervalMs)
paymentSweepTimer.unref()

/**
 * Poda la cola de enfriamiento de direcciones.
 *
 * Va colgada del mismo barrido que ya corre y no de un temporizador propio: es
 * una sola consulta, no urge, y un `setInterval` mas es un lugar mas donde algo
 * puede quedar corriendo despues de un reload.
 */
/**
 * El barrido de sesiones: vence lo vencido y recoge lo abandonado.
 *
 * Cada minuto y no cada quince: el reloj de una sesion es lo que el cliente esta
 * mirando, y una maquina que sigue viva cinco minutos despues de las 15:00 es
 * hierro que le estamos negando al que espera en la cola.
 *
 * Encadenado con `setTimeout` y no `setInterval`, por el mismo motivo que los
 * demas ciclos de este archivo: si un barrido tarda mas que el intervalo --- y
 * destruir varias VMs tarda ---, `setInterval` largaria el siguiente encima.
 */
let sesionesTimer = null
const SESIONES_BARRIDO_MS = 60_000

async function runSesionesSweep () {
  try {
    const r = await sesiones.barrer()
    if (r.vencidas || r.abandonadas) {
      console.log(`[sesion] barrido: ${r.vencidas} vencida(s), ${r.abandonadas} recogida(s)`)
    }
  } catch (err) {
    console.error(`[sesion] el barrido fallo: ${err.message}`)
  }

  // Colgado del mismo ciclo y no de un temporizador propio: es una consulta, no
  // urge al segundo, y un `setInterval` mas es un lugar mas donde algo puede
  // quedar corriendo despues de un reload. Va en su propio `try` para que un
  // fallo del barrido de sesiones no se lo lleve puesto.
  try {
    const v = await vencimientoDeVms.barrer()
    if (v.borradas) console.log(`[vencimiento] ${v.borradas} maquina(s) borrada(s) por vencimiento`)
  } catch (err) {
    console.error(`[vencimiento] el barrido fallo: ${err.message}`)
  }

  sesionesTimer = setTimeout(runSesionesSweep, SESIONES_BARRIDO_MS)
}
sesionesTimer = setTimeout(runSesionesSweep, 15_000)

/**
 * Los despertadores de las sesiones vivas, uno por sesion y a la hora exacta.
 *
 * Viven en memoria, asi que un reinicio del backend se los lleva. Esto los
 * vuelve a poner. Las que vencieron mientras el proceso estaba caido disparan
 * enseguida --- no esperan al barrido ---, que es lo que hace que reiniciar el
 * panel no le regale tiempo a nadie.
 */
sesiones.rearmarCortes()
  .then((n) => { if (n) console.log(`[sesion] ${n} sesion(es) viva(s) con su corte programado`) })
  .catch((err) => console.error(`[sesion] no se pudieron rearmar los cortes: ${err.message}`))

async function purgarEnfriamientoDeIps () {
  try {
    const borradas = await privateIpAllocator.purgarEnfriamiento()
    if (borradas) console.log(`[red] ${borradas} direccion(es) salieron de la cola de enfriamiento`)
  } catch (err) {
    console.error(`[red] no se pudo purgar la cola de enfriamiento: ${err.message}`)
  }
}


/**
 * Worker de la cola de correo.
 *
 * `setTimeout` encadenado y no `setInterval`, por el mismo motivo que el ciclo de
 * cobro: un SMTP lento puede hacer que una pasada dure mas que el intervalo, y
 * con `setInterval` se encimarian dos workers mandando las mismas filas. La
 * marca `sending` los protegeria igual, pero es mejor no depender de eso.
 *
 * Si el SMTP no esta configurado, `drainOnce` corta enseguida: el timer sigue
 * andando y el dia que se carguen las credenciales empieza a drenar solo, sin
 * reiniciar el servicio.
 */
let mailTimer = null

async function runMailQueue () {
  try {
    const r = await mailQueue.drainOnce()
    if (!r.skipped && (r.enviados || r.fallados || r.vencidos)) {
      console.log(`[mail] ${r.enviados} enviado(s), ${r.fallados} con error, ${r.vencidos} vencido(s)`)
    }
  } catch (err) {
    console.error(`[mail] el worker de la cola fallo: ${err.message}`)
  } finally {
    mailTimer = setTimeout(runMailQueue, config.mail.queueIntervalMs)
  }
}

mailTimer = setTimeout(runMailQueue, config.mail.queueIntervalMs)

const consoleSweep = setInterval(async () => {
  if (!wss.clients.size) return

  const porUsuario = new Map()
  for (const ws of wss.clients) {
    if (ws.cibercpAlive === false) {
      // No contesto el ping del barrido anterior.
      try { ws.terminate() } catch { /* ya cerrado */ }
      continue
    }
    ws.cibercpAlive = false
    try { ws.ping() } catch { /* ya cerrado */ }

    if (ws.cibercpUserId) {
      if (!porUsuario.has(ws.cibercpUserId)) porUsuario.set(ws.cibercpUserId, [])
      porUsuario.get(ws.cibercpUserId).push(ws)
    }
  }

  if (!porUsuario.size) return

  // El LATIDO de la sesion. Se toma de aca y no de un endpoint que la pantalla
  // llame cada tanto: lo que interesa saber es si la consola sigue conectada, y
  // este barrido ya lo sabe -- acaba de mandarle un ping a cada WebSocket vivo.
  // Un latido por HTTP mentiria en el caso que importa: una pestaña abierta con
  // la consola caida seguiria diciendo "estoy acá".
  db('sesiones')
    .whereIn('user_id', [...porUsuario.keys()])
    .where('estado', 'activa')
    .update({ visto_at: db.fn.now() })
    .catch((err) => console.error(`[sesion] no se pudo registrar el latido: ${err.message}`))

  try {
    const inactivos = await db('users')
      .whereIn('id', [...porUsuario.keys()])
      .andWhereNot('status', 'active')
      .pluck('id')

    for (const id of inactivos) {
      for (const ws of porUsuario.get(id) || []) {
        console.warn(`[console] cerrando consola del usuario ${id}: la cuenta ya no esta activa`)
        // 1008 = violacion de politica. El navegador lo muestra como corte
        // limpio, no como error de red.
        try { ws.close(1008, 'La cuenta esta suspendida') } catch { /* ya cerrado */ }
      }
    }
  } catch (err) {
    console.error(`[console] el barrido de consolas fallo: ${err.message}`)
  }
}, CONSOLE_SWEEP_MS)

consoleSweep.unref()

async function shutdown (signal) {
  console.log(`[cibercp] ${signal} recibido, cerrando...`)

  // Sin esto, un ciclo agendado mantiene vivo el event loop y el proceso no sale.
  if (networkTimer) clearTimeout(networkTimer)
  if (mailTimer) clearTimeout(mailTimer)
  if (buildWatchTimer) clearTimeout(buildWatchTimer)
  if (sesionesTimer) clearTimeout(sesionesTimer)
  clearInterval(consoleSweep)
  clearInterval(tokenPruneTimer)
  clearInterval(paymentSweepTimer)

  // Cerrar las consolas primero. `server.close()` solo deja de aceptar
  // conexiones nuevas: NO corta las abiertas, y un WebSocket de consola
  // queda abierto indefinidamente. Sin esto el callback de close() no se
  // dispara nunca, systemd espera su TimeoutStopSec completo y recien ahi manda
  // SIGKILL -- se midieron 90s de caida en cada reinicio, durante los cuales
  // nginx devuelve 502 a todo el panel.
  for (const client of wss.clients) {
    try { client.terminate() } catch { /* ya cerrado */ }
  }
  wss.close()

  server.close(async () => {
    await db.destroy()
    process.exit(0)
  })

  // nginx mantiene conexiones keep-alive contra el upstream, y `server.close()`
  // espera a que se cierren solas. Cortarlas explicitamente es lo que permite
  // que el callback de arriba corra en el acto y el proceso salga con codigo 0
  // en vez de por el timeout de abajo.
  server.closeIdleConnections()
  setTimeout(() => server.closeAllConnections(), 1_000)

  // Red de seguridad si alguna conexion igual queda colgada. SIN `.unref()`:
  // un timer unref'd no mantiene vivo el proceso y puede no llegar a dispararse,
  // que es justamente lo que hacia falta que ocurriera aca.
  setTimeout(() => {
    console.log('[cibercp] cierre forzado tras 8s de espera')
    process.exit(1)
  }, 8_000)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

// SIGHUP NO cierra el panel, y por eso se registra un handler que no hace nada:
// alcanza con que exista para tapar la accion por defecto de Node, que es terminar.
// Para un demonio la señal no significa nada --no hay configuracion que recargar--
// pero fue exactamente lo que mato al proceso el 10/08/2026, cuando la consola serie
// adoptaba el pty de una VM como terminal de control.
//
// Aquel `O_NOCTTY` es el arreglo de la causa; esto es la red por si alguna vez otro
// camino vuelve a adoptar una terminal: que quede escrito en el log en lugar de tirar
// abajo la API entera y en silencio. No se reusa `shutdown()` a proposito -- cerrar
// limpio seguiria siendo cerrar, que es justo lo que no queremos que pase.
process.on('SIGHUP', () => {
  console.warn('[cibercp] SIGHUP recibido: se ignora (el panel no se cierra por una terminal)')
})
