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
const serialConsole = require('./services/serialConsole')
const billing = require('./services/billing')
const libvirtDomain = require('./services/libvirtDomain')
const networkEngine = require('./services/networkEngine')
const wgEngine = require('./services/wgEngine')
const vpnEligibility = require('./services/vpnEligibility')
const vpnNetworks = require('./services/vpnNetworks')
const vpcNetworks = require('./services/vpcNetworks')
const mailer = require('./services/mailer')
const mailQueue = require('./services/mailQueue')
const authTokens = require('./services/authTokens')
const trialAccounts = require('./services/trialAccounts')
const vmProvisioning = require('./services/vmProvisioning')
const vmAutostart = require('./services/vmAutostart')
const templateBuild = require('./services/templateBuild')
const audit = require('./middleware/audit')
const payments = require('./routes/payments')

const server = app.listen(config.server.port, config.server.bindAddr, () => {
  console.log(`[vpscp] API escuchando en http://${config.server.bindAddr}:${config.server.port} (${config.env})`)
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
 * Ciclo de cobro de creditos.
 *
 * Se agenda con `setTimeout` encadenado y no con `setInterval` a proposito: si
 * un ciclo tarda mas que el intervalo -muchas VMs, base lenta-, `setInterval`
 * encolaria el siguiente encima y dos ciclos concurrentes se pisarian
 * cobrandole dos veces a la misma VM. Encadenado, el proximo se agenda recien
 * cuando el anterior termino.
 *
 * El cobro no depende del intervalo: se prorratea por segundos transcurridos,
 * asi que un ciclo que se atrasa cobra igual, solo que mas tarde.
 */
let billingTimer = null

async function runBillingCycle () {
  try {
    const { charges, suspended, suspendedNetworks } = await billing.chargeCycle()
    if (charges.length) {
      const total = charges.reduce((a, c) => a + c.amount, 0)
      console.log(`[billing] ${charges.length} recurso(s) cobrados, total ${total.toFixed(6)}`)
    }
    for (const red of suspendedNetworks) {
      console.warn(`[billing] red VPN "${red.name}" (usuario ${red.email}) suspendida por falta de creditos`)
    }

    // UN correo por usuario, no uno por recurso.
    //
    // Alguien con cuatro VMs y una red VPN recibiria cinco mensajes identicos en
    // el mismo minuto. Se agrupa por `userId` ANTES del bucle de apagado, y
    // ademas `enqueue` lleva `dedupeHours: 24` como segundo cinturon: el ciclo
    // corre cada minuto, y hoy no repite solo porque `findInsolventUsers` filtra
    // por `admin_suspended = 0` -- una propiedad del codigo de hoy, no una
    // garantia.
    const porUsuario = new Map()
    for (const item of [...suspended, ...suspendedNetworks]) {
      if (!porUsuario.has(item.userId)) porUsuario.set(item.userId, { email: item.email, recursos: [] })
      porUsuario.get(item.userId).recursos.push(item.name)
    }
    for (const [userId, datos] of porUsuario) {
      try {
        if (!mailer.isConfigured()) break
        const u = await db('users').where({ id: userId }).select('full_name', 'locale').first()
        const settings = await billing.getSettings()
        const saldo = await db('users').where({ id: userId }).select('credits').first()

        // Una plantilla distinta si lo que se suspendio incluye una VM de prueba
        // con fecha de borrado puesta, y no es un detalle de redaccion: el texto
        // de `service.suspended` promete literalmente "No se borro nada", y para
        // una VM de prueba eso pasa a ser mentira. Mandarle ese correo a quien
        // esta por perder su maquina seria lo peor que puede hacer este cambio.
        //
        // La fecha se lee de la base y no se recalcula: es la que quedo congelada
        // al suspender, que es la unica que el barrido va a respetar.
        // La fecha se formatea EN SQL. Pasarla por `new Date(...)` la correria
        // tres horas -- el driver devuelve los DATETIME etiquetados UTC con la
        // hora local adentro, la nota 2 del encabezado de `billing.js`-- y una
        // fecha de borrado equivocada en el correo es de las peores formas de
        // estar mal: la persona planifica con ella.
        const aBorrar = await db('vms')
          .where({ owner_user_id: userId, created_by_trial: true })
          .whereNotNull('trial_delete_after')
          .orderBy('trial_delete_after')
          .select(db.raw("DATE_FORMAT(trial_delete_after, '%d/%m/%Y %H:%i') AS cuando"))
          .first()

        await mailQueue.enqueue({
          userId,
          to: datos.email,
          templateKey: aBorrar ? 'service.suspendedTrial' : 'service.suspended',
          locale: (u && u.locale) || 'es',
          variables: {
            full_name: (u && u.full_name) || '',
            delete_at: aBorrar ? aBorrar.cuando : '',
            // El nombre de la variable lo fija la plantilla, y las variables de
            // plantilla estan en ingles como todas las demas (`full_name`,
            // `vm_name`). Mandar `recursos` la dejaba vacia: el correo salia sin
            // decir QUE se suspendio, que es el unico dato que importa.
            resources: datos.recursos.join(', '),
            // Seis decimales, la escala real de `users.credits`. Con cuatro, la
            // deuda de quien compraba minutos salia "-0.0005" en el correo: un
            // numero que no coincidia con ninguno de los que veia en el panel.
            balance: Number(saldo.credits).toFixed(6),
            currency: settings.currency,
            billing_url: `${config.mail.panelPublicUrl || ''}/profile`
          },
          dedupeHours: 24
        })
      } catch (err) {
        console.error(`[mail] no se pudo avisar la suspension al usuario ${userId}: ${err.message}`)
      }
    }
    for (const vm of suspended) {
      console.warn(`[billing] ${vm.name} (usuario ${vm.email}) suspendida por falta de creditos`)
      // El apagado va por fuera del servicio de facturacion, que no habla con
      // libvirt. Si falla, la VM queda marcada como suspendida igual: no puede
      // volver a encenderse y el proximo ciclo reintenta.
      try {
        await libvirtDomain.stopForSuspension(vm.name)
        // `last_known_state` se actualiza DESPUES de apagar de verdad, no junto
        // con la marca de suspension: si el apagado falla, dejar la fila
        // diciendo "shut off" mentiria sobre una VM que sigue corriendo. La
        // suspension manual hace lo mismo, y sin esto la automatica dejaba la
        // columna en `running` con el dominio ya apagado.
        await db('vms').where({ id: vm.id }).update({
          last_known_state: 'shut off',
          state_synced_at: db.fn.now(),
          updated_at: db.fn.now()
        })
      } catch (err) {
        console.error(`[billing] no se pudo apagar ${vm.name}: ${err.message}`)
      }
    }

    // La regla de la VPN se evalua DESPUES de suspender las VMs, y el orden no
    // es casual: suspender la ultima maquina privada de alguien es justo lo que
    // deja a su red sin destino, y con el orden invertido esa red seguiria viva
    // un ciclo entero de mas.
    const vpn = await vpnEligibility.reconciliarSuspensiones()
    for (const red of vpn.suspendidas) {
      console.warn(`[vpn] red "${red.name}" suspendida: su dueno no tiene maquinas privadas activas`)
    }
    for (const red of vpn.reetiquetadas) {
      // No es una suspension nueva -- la red ya estaba abajo-- pero si un cambio
      // de estado que importa: a partir de aca una recarga ya no la levanta,
      // porque lo que le falta no se arregla pagando.
      console.warn(`[vpn] red "${red.name}": el motivo de la suspension pasa a "${billing.SUSPEND_REASON_VPN_SIN_VM}"`)
    }
    for (const red of vpn.reanudadas) {
      console.log(`[vpn] red "${red.name}" reanudada: su dueno volvio a tener una maquina privada activa`)
    }

    // Marcar la fila no corta nada por si solo: el peer sigue en el kernel y las
    // reglas siguen en nftables hasta que alguien reconcilia. Es el mismo perfil
    // de fallo que dejar los sets vivos tras un `nft flush` -- nada falla, el
    // estado queda mal en silencio y el acceso sobrevive a su propia baja.
    if (suspendedNetworks.length || vpn.suspendidas.length || vpn.reanudadas.length) {
      await wgEngine.syncAllPeers().catch(err =>
        console.error(`[vpn] no se pudieron reconciliar los peers tras el ciclo de cobro: ${err.message}`))
      await networkEngine.syncAllRules().catch(err =>
        console.error(`[vpn] no se pudo reconciliar el firewall tras el ciclo de cobro: ${err.message}`))
    }
  } catch (err) {
    // Un ciclo que falla no debe tumbar el proceso: se reintenta en el
    // siguiente y, como el cobro se prorratea, no se pierde tiempo facturable.
    console.error(`[billing] el ciclo de cobro fallo: ${err.message}`)
  } finally {
    billingTimer = setTimeout(runBillingCycle, config.billing.cycleIntervalMs)
  }
}

billingTimer = setTimeout(runBillingCycle, config.billing.cycleIntervalMs)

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

  // Los peers de la VPN van en su propio try: que falle el firewall no debe
  // dejar de reconciliar los tuneles, ni al reves. Son dos estados distintos del
  // host y cada uno se cura solo.
  try {
    const r = await wgEngine.syncAllPeers()
    if (r.skipped) {
      // No es un error: la interfaz puede no existir todavia. Se dice una vez
      // por ciclo para que no pase inadvertido que la VPN no esta operativa.
      console.warn(`[vpn] reconcile omitido: ${r.reason}`)
    } else if (r.agregados.length || r.quitados.length) {
      // Un sync que corrige es una senal, no una operacion de rutina: en
      // regimen no deberia mover nada.
      console.warn(`[vpn] reconcile: +${r.agregados.length} peers, -${r.quitados.length} peers (esperados: ${r.esperados})`)
    }
    await wgEngine.refreshHandshakes()
  } catch (err) {
    console.error(`[vpn] el reconcile de peers fallo: ${err.message}`)
  }

  networkTimer = setTimeout(runNetworkReconcile, config.network.reconcileIntervalMs)
}

if (config.network.reconcileIntervalMs > 0) {
  networkTimer = setTimeout(runNetworkReconcile, config.network.reconcileIntervalMs)
}

/**
 * Reposicion de los peers de la VPN al arrancar.
 *
 * `wg2.conf` NO lleva peers: los administra el panel y viven en la base. Sin
 * esto, un `wg-quick down/up` -- o un reinicio del host -- dejaria la interfaz
 * levantada y vacia, con todos los integrantes desconectados y sin que nada lo
 * indique. Corre en segundo plano para no demorar el arranque de la API.
 */
wgEngine.syncAllPeers()
  .then((r) => {
    if (r.skipped) console.warn(`[vpn] sin reponer peers al arrancar: ${r.reason}`)
    else console.log(`[vpn] ${r.esperados} peer(s) sincronizados con el kernel (+${r.agregados.length}, -${r.quitados.length})`)
  })
  .catch((err) => console.error(`[vpn] no se pudieron reponer los peers al arrancar: ${err.message}`))

/**
 * Consolas de VM (`/ws/console/:id`, `/ws/serial/:id`): fuera de Express a proposito,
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

  const match = url.pathname.match(/^\/ws\/(console|serial)\/(\d+)$/)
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
  ws.vpscpUserId = claim.userId
  ws.vpscpAlive = true
  ws.on('pong', () => { ws.vpscpAlive = true })

  const handler = claim.kind === 'console' ? spiceProxy : serialConsole
  handler.attach(ws, claim.vmId).catch(() => ws.close(1011, 'Error interno de la consola'))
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
 * Barrido de VMs de prueba vencidas: las borra de verdad.
 *
 * Es la PRIMERA accion destructiva automatica del panel, y todo lo que sigue esta
 * escrito con eso en mente.
 *
 * Va con `setTimeout` encadenado y no con `setInterval` por el mismo motivo que
 * el ciclo de cobro, pero con la apuesta mas alta: borrar una VM incluye apagar
 * el dominio y esperar hasta diez segundos por cada una, asi que una pasada con
 * varias VMs puede tardar mas que el intervalo. Con `setInterval`, dos pasadas
 * concurrentes elegirian la misma VM -- la primera todavia no borro la fila-- y la
 * segunda se comeria un 409 de `beginOp`. No romperia nada, pero ensuciaria el
 * log con errores que no son errores.
 *
 * `deleteVm` regenera el ruleset de nftables por VM. Con borrados de a una eso no
 * se nota, y no se optimiza a una sola pasada final a proposito: hacerlo obligaria
 * a partir `deleteVm` en dos, y una funcion que borra una VM PERO deja el firewall
 * a medias es una trampa para el proximo que la llame desde otro lado.
 */
let trialSweepTimer = null

async function runTrialSweep () {
  try {
    const vencidas = await trialAccounts.vmsDePruebaVencidas()
    let borradas = 0

    for (const vm of vencidas) {
      try {
        // Se revalida contra la base antes de tocar nada. Entre el SELECT de
        // arriba y este instante el dueño pudo recargar: el ciclo de cobro le
        // reanima la VM y le limpia la fecha, y borrarla igual seria destruir algo
        // que la persona acaba de pagar para conservar. Es la misma precaucion que
        // toma `barrerPendientes` antes de marcar un pago vencido.
        const sigueVencida = await db('vms')
          .where({ id: vm.id, created_by_trial: true, admin_suspended: true })
          .whereRaw('trial_delete_after < NOW()')
          .first()
        if (!sigueVencida) continue

        await vmProvisioning.deleteVm(vm)
        borradas++

        // Sin actor: la fila queda con `actor_user_id` NULL, que la bitacora ya
        // soporta. El `reason` es lo que hace util al registro -- sin el, una baja
        // automatica se lee igual que una que pidio el usuario.
        await audit.record({}, {
          action: 'vm.delete',
          targetType: 'vm',
          targetId: vm.id,
          details: { name: vm.name, reason: 'trial_expired' }
        })

        await borrarRedesVpnSinDestino(vm)
        await borrarRedesInternasSinDestino(vm)
        await avisarBorradoDePrueba(vm)
      } catch (err) {
        // Por VM y no por pasada: una que este en pleno alta devuelve 409 desde
        // `beginOp`, y sin este catch esa sola cancelaria el barrido de todas las
        // demas. Se saltea y se reintenta en la corrida siguiente.
        console.error(`[trial] no se pudo borrar la VM de prueba ${vm.name}: ${err.message}`)
      }
    }

    if (borradas) console.log(`[trial] ${borradas} VM(s) de prueba borradas por vencimiento`)
  } catch (err) {
    console.error(`[trial] el barrido de VMs de prueba fallo: ${err.message}`)
  } finally {
    if (config.trial.sweepIntervalMs > 0) {
      trialSweepTimer = setTimeout(runTrialSweep, config.trial.sweepIntervalMs)
    }
  }
}

/**
 * Lo ultimo que le queda a la cuenta cuando el barrido se lleva su ultima VM: la
 * red VPN.
 *
 * El barrido recuperaba todo lo demas -- disco, seed ISO, dominio de libvirt, la
 * IP del pool, las reglas de nftables-- y dejaba la red, que sobrevive porque su
 * unico lazo con la maquina es `vpn_network_vms`, y esa fila se va sola por
 * CASCADE sin que nadie se entere. El resultado era una red sin destino que
 * retiene su bloque del rango para siempre: ninguna regla del sistema la mira
 * despues, porque `vpnEligibility` la SUSPENDE pero nunca la borra, y a una
 * cuenta de prueba que vencio justamente porque nadie la paga no va a volver
 * nadie a borrarla a mano.
 *
 * Las tres condiciones que habilitan el borrado -- y por que son las mas
 * estrictas y no las mas naturales-- estan en `vpnNetworks.redesHuerfanasDeTrial`.
 * El borrado que pide un usuario desde el panel NO pasa por aca y no borra
 * ninguna red: alla la persona sigue teniendo su cuenta y puede crear otra
 * maquina mañana, y llevarse su VPN --con los pares de claves de todos sus
 * integrantes-- seria destruir algo que no pidio.
 *
 * Va DESPUES del borrado de la VM a proposito: la condicion "al dueño no le queda
 * ninguna maquina" recien es cierta cuando la fila ya no esta.
 *
 * Y va con su propio `try`, igual que el aviso, por un motivo que no es de
 * prolijidad: si dejara caer el error en el `catch` por VM de arriba, el log
 * diria "no se pudo borrar la VM de prueba X" sobre una VM que si se borro, se
 * audito y se aviso -- y mandaria a quien lo lea a buscar exactamente al lado del
 * problema.
 */
async function borrarRedesVpnSinDestino (vm) {
  try {
    const redes = await vpnNetworks.redesHuerfanasDeTrial({ userId: vm.owner_user_id })
    for (const red of redes) {
      const { peers } = await vpnNetworks.eliminarRed(red)
      // Mismo formato actor-less que la baja de la VM, y con el mismo `reason`:
      // sin el, una red que se llevo el barrido se lee igual que una que el
      // dueño borro desde el panel.
      await audit.record({}, {
        action: 'vpn.network.delete',
        targetType: 'vpn_network',
        targetId: red.id,
        details: { name: red.name, peers, reason: 'trial_expired' }
      })
      console.log(`[trial] red VPN "${red.name}" borrada: a su dueño no le quedan maquinas`)
    }
  } catch (err) {
    console.error(`[trial] no se pudieron borrar las redes VPN del dueño de ${vm.name}: ${err.message}`)
  }
}

/**
 * Lo mismo para las redes internas, y en una funcion APARTE.
 *
 * No es prolijidad: si estuviera dentro de la de la VPN, una falla del lado de
 * la VPN se llevaria puesto el barrido de redes internas y viceversa, cuando no
 * tienen nada que ver entre si. Y con su propio `try` por el mismo motivo que la
 * otra -- un error aca no debe leerse como "no se pudo borrar la VM".
 *
 * El borrado es MENOS grave que el de una VPN: no destruye claves, una red
 * interna es un nombre y una lista de ids. Va igual porque el criterio pedido es
 * que se borren en los mismos casos, y porque una red cuyo dueño se quedo sin
 * maquinas no puede volver a servir para nada.
 */
async function borrarRedesInternasSinDestino (vm) {
  try {
    const redes = await vpcNetworks.redesInternasHuerfanasDeTrial({ userId: vm.owner_user_id })
    for (const red of redes) {
      const { vms } = await vpcNetworks.eliminarRed(red)
      await audit.record({}, {
        action: 'vpc.network.delete',
        targetType: 'vpc_network',
        targetId: red.id,
        details: { name: red.name, vms, reason: 'trial_expired' }
      })
      console.log(`[trial] red interna "${red.name}" borrada: a su dueño no le quedan maquinas`)
    }
  } catch (err) {
    console.error(`[trial] no se pudieron borrar las redes internas del dueño de ${vm.name}: ${err.message}`)
  }
}

/** El aviso posterior. No puede hacer fracasar un borrado ya cometido. */
async function avisarBorradoDePrueba (vm) {
  try {
    if (!mailer.isConfigured()) return
    const dueño = await db('users').where({ id: vm.owner_user_id }).select('id', 'email', 'full_name', 'locale').first()
    if (!dueño) return
    await mailQueue.enqueue({
      userId: dueño.id,
      to: dueño.email,
      templateKey: 'vm.trialDeleted',
      locale: dueño.locale || 'es',
      variables: { full_name: dueño.full_name, vm_name: vm.name }
    })
  } catch (err) {
    console.error(`[mail] no se pudo avisar el borrado de la VM de prueba ${vm.name}: ${err.message}`)
  }
}

if (config.trial.sweepIntervalMs > 0) {
  // Se demora un minuto igual que los otros barridos, para no competir con el
  // arranque -- y menos este, que la primera vez puede encontrar trabajo acumulado.
  trialSweepTimer = setTimeout(runTrialSweep, 60_000)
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
    if (ws.vpscpAlive === false) {
      // No contesto el ping del barrido anterior.
      try { ws.terminate() } catch { /* ya cerrado */ }
      continue
    }
    ws.vpscpAlive = false
    try { ws.ping() } catch { /* ya cerrado */ }

    if (ws.vpscpUserId) {
      if (!porUsuario.has(ws.vpscpUserId)) porUsuario.set(ws.vpscpUserId, [])
      porUsuario.get(ws.vpscpUserId).push(ws)
    }
  }

  if (!porUsuario.size) return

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
  console.log(`[vpscp] ${signal} recibido, cerrando...`)

  // Sin esto, un ciclo agendado mantiene vivo el event loop y el proceso no sale.
  if (billingTimer) clearTimeout(billingTimer)
  if (networkTimer) clearTimeout(networkTimer)
  if (mailTimer) clearTimeout(mailTimer)
  if (trialSweepTimer) clearTimeout(trialSweepTimer)
  if (buildWatchTimer) clearTimeout(buildWatchTimer)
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
    console.log('[vpscp] cierre forzado tras 8s de espera')
    process.exit(1)
  }, 8_000)
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))

// SIGHUP NO cierra el panel, y por eso se registra un handler que no hace nada:
// alcanza con que exista para tapar la accion por defecto de Node, que es terminar.
// Para un demonio la señal no significa nada --no hay configuracion que recargar--
// pero fue exactamente lo que mato al proceso el 10/08/2026, cuando la consola serie
// adoptaba el pty de una VM como terminal de control (ver services/serialConsole.js).
//
// Aquel `O_NOCTTY` es el arreglo de la causa; esto es la red por si alguna vez otro
// camino vuelve a adoptar una terminal: que quede escrito en el log en lugar de tirar
// abajo la API entera y en silencio. No se reusa `shutdown()` a proposito -- cerrar
// limpio seguiria siendo cerrar, que es justo lo que no queremos que pase.
process.on('SIGHUP', () => {
  console.warn('[vpscp] SIGHUP recibido: se ignora (el panel no se cierra por una terminal)')
})
