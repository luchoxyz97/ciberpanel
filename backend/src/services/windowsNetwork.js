'use strict'

/**
 * Reconciliacion de la configuracion de red de las VMs Windows.
 *
 * Por que existe: cloudbase-init resulto no ser confiable para esto. Se
 * observaron dos fallas distintas, ambas silenciosas y ambas dejando la VM con
 * una APIPA 169.254.x.x (o sea sin red):
 *
 *   1. Su `NetworkConfigPlugin` no soporta IP /32 con gateway fuera de subred
 *      (Windows error 87). Se resolvio dejando de mandarle `network-config`.
 *   2. El `UserDataPlugin` ejecuto el script del panel en el primer arranque y
 *      termino en 1 segundo, con codigo 0 y sin ninguna salida -- ni siquiera
 *      llego a abrir su transcript. El MISMO script, corrido despues a mano,
 *      funciona perfecto. Cloudbase-init igual marca el plugin como "ya
 *      ejecutado" y nunca reintenta.
 *
 * En vez de seguir peleando con el momento en que cloudbase-init decide correr,
 * el panel verifica el resultado y lo corrige por su cuenta. El canal es el
 * qemu-guest-agent (virtio-serial), que funciona aunque la VM no tenga red --
 * que es exactamente el caso a reparar.
 *
 * Es idempotente: si la IP y la ruta por defecto ya estan puestas, no hace nada.
 *
 * ---------------------------------------------------------------------------
 * POR QUE EL SCRIPT PONE ANTES DE SACAR
 * ---------------------------------------------------------------------------
 *
 * Hasta el 2026-08-18 este script -- y el user-data, que hace lo mismo-- abrian
 * borrando: DHCP off, `Remove-NetIPAddress` de todo y `Remove-NetRoute` de la
 * default, y recien despues creaban lo nuevo. Entre las dos mitades hay una
 * ventana en la que el huesped no tiene red, y en Windows 10 LTSC esa ventana se
 * cierra sola: el SKU cliente se REINICIA durante el primer arranque
 * (`Rename-Computer` + el reinicio de cloudbase-init), y el reinicio mata el
 * PowerShell a mitad de camino -- en la VM `desarollo-lucho` (2026-08-18) el
 * transcript termina en `TerminatingError(): "The pipeline has been stopped."`
 * un segundo despues de haber detectado la placa.
 *
 * Lo que quedo de esa VM: la IP y la ruta on-link volvieron solas al reiniciar
 * (son configuracion persistente), y la ruta por defecto NO, porque era lo unico
 * que el bloque de limpieza habia borrado. Windows arranco con IP y sin puerta
 * de enlace, y asi se quedo.
 *
 * De ahi las dos reglas de este modulo:
 *
 *   - Se PONE primero (IP, on-link, default, DNS, MTU) y se saca despues solo lo
 *     que sobra. Un script que muere a la mitad deja la red como estaba o mejor,
 *     nunca peor.
 *   - Se verifica la RUTA POR DEFECTO, no solo la IP. Mirando la IP sola, una VM
 *     sin puerta de enlace pasa por sana para siempre: `ensureNetwork` contesta
 *     `ok`, el boton «Reparar red» no toca nada y el panel la muestra lista.
 */

const guestAgent = require('./guestAgent')

/** Marca de la salida que leen `leerVeredicto` y los dos scripts. */
const VEREDICTO = /CIBERCP ip=([01]) gw=([01]) nh=(\S+)/

/**
 * Primer adaptador fisico activo. Comun a los dos scripts: el que aplica y el
 * que solo mira. Tienen que elegir LA MISMA placa o el sondeo estaria
 * verificando una interfaz distinta de la que se configuro.
 */
const BLOQUE_ADAPTADOR = `
$nic = Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
if (-not $nic) { Write-Output 'SIN-ADAPTADOR'; exit 1 }
$idx = $nic.ifIndex`.trim()

/**
 * Lo que el panel necesita saber del huesped, en una linea:
 * `CIBERCP ip=1 gw=0 nh=-` = tiene la IP, no tiene la ruta por defecto esperada, y
 * hoy no hay ninguna default puesta.
 *
 * Son tres hechos y no un OK/FALLO unico a proposito: "la IP entro pero la ruta
 * no" es exactamente el estado que hay que poder nombrar, y con un veredicto
 * unico se confunde con "no entro nada".
 */
function bloqueDeVerificacion ({ ipAddress, gatewayIp }) {
  return `
$ipOk = [bool](Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -eq '${ipAddress}' })
$default = Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' } | Select-Object -First 1
$nh = if ($default) { $default.NextHop } else { '-' }
$gwOk = ${gatewayIp ? `[bool]($default -and $default.NextHop -eq '${gatewayIp}')` : '$true'}
Write-Output ('CIBERCP ip={0} gw={1} nh={2}' -f [int]$ipOk, [int]$gwOk, $nh)`.trim()
}

/**
 * Las dos rutas del huesped: la on-link al gateway y la default colgada de ella.
 *
 * Parece un detalle y es el centro del asunto, porque Windows trata a los dos
 * almacenes -- el activo (lo que rige ahora) y el persistente (lo que vuelve al
 * reiniciar)-- de forma distinta, y las dos rutas tampoco se comportan igual:
 *
 *  - La **on-link** se puede escribir en cada almacen por separado, explicito.
 *    Su next-hop es 0.0.0.0, no hay nada que validar.
 *  - La **default** NO: escribirla directo en el persistente falla con
 *    `Invalid parameter PolicyStore PersistentStore` (Windows error 87), porque
 *    su next-hop queda fuera de la subred /32 del huesped y en ese almacen no
 *    existe la on-link contra la cual validarlo. Comprobado en Windows 10 LTSC.
 *
 * La unica llamada que deja la default en LOS DOS es la que no lleva
 * `-PolicyStore`... y esa se niega con `Instance MSFT_NetRoute already exists`
 * si la ruta ya esta en el almacen activo -- y entonces tampoco escribe la
 * persistente. Justo el caso de una VM a la que alguien ya le puso la ruta a
 * mano: sigue sin internet despues del proximo reinicio.
 *
 * De ahi las tres ramas. La del medio es el unico borrado que este script hace
 * antes de poner, y es deliberado: solo ocurre cuando la persistente falta, o
 * sea en la VM que hoy arranca sin puerta de enlace.
 */
function bloqueDeRutas (gatewayIp, prefixLen) {
  return `# El gateway ${gatewayIp} queda fuera de la subred /${prefixLen}: primero se lo
# declara alcanzable on-link (NextHop 0.0.0.0) y recien ahi se puede colgar la
# default de el. Es lo que cloudbase-init NO sabe hacer.
New-NetRoute -InterfaceIndex $idx -DestinationPrefix '${gatewayIp}/32' -NextHop '0.0.0.0' -PolicyStore ActiveStore -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
New-NetRoute -InterfaceIndex $idx -DestinationPrefix '${gatewayIp}/32' -NextHop '0.0.0.0' -PolicyStore PersistentStore -Confirm:$false -ErrorAction SilentlyContinue | Out-Null

# La default, en los dos almacenes. El porque de las tres ramas esta en el
# comentario de \`bloqueDeRutas\` (services/windowsNetwork.js).
$activa = Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -PolicyStore ActiveStore -ErrorAction SilentlyContinue |
    Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -and $_.NextHop -eq '${gatewayIp}' }
$persistente = Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -PolicyStore PersistentStore -ErrorAction SilentlyContinue |
    Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -and $_.NextHop -eq '${gatewayIp}' }
if (-not $persistente) {
    if ($activa) {
        Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -PolicyStore ActiveStore -ErrorAction SilentlyContinue |
            Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' } |
            Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue
    }
    New-NetRoute -InterfaceIndex $idx -DestinationPrefix '0.0.0.0/0' -NextHop '${gatewayIp}' -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
} elseif (-not $activa) {
    New-NetRoute -InterfaceIndex $idx -DestinationPrefix '0.0.0.0/0' -NextHop '${gatewayIp}' -PolicyStore ActiveStore -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
}`
}

/**
 * Script que deja la interfaz con IP estatica, ruta on-link, default, DNS y MTU.
 * Es el mismo procedimiento que el user-data, aca reducido a lo esencial.
 */
function buildConfigScript ({ ipAddress, prefixLen, gatewayIp, mtu, dnsServers }) {
  const dns = dnsServers.map((d) => `'${d}'`).join(',')
  return `
$ErrorActionPreference = 'Continue'
${BLOQUE_ADAPTADOR}

# --- Poner ------------------------------------------------------------------
# Todo lo de este bloque es idempotente: si ya esta, el alta falla en silencio y
# no pasa nada. Va PRIMERO para que una interrupcion no deje al huesped sin red
# (ver el encabezado del modulo).
Set-NetIPInterface -InterfaceIndex $idx -Dhcp Disabled -ErrorAction SilentlyContinue
New-NetIPAddress -InterfaceIndex $idx -IPAddress '${ipAddress}' -PrefixLength ${prefixLen} -ErrorAction SilentlyContinue | Out-Null
${gatewayIp ? bloqueDeRutas(gatewayIp, prefixLen) : '# Sin gateway conocido no se toca ninguna ruta: ni se pone ni se saca.'}
Set-DnsClientServerAddress -InterfaceIndex $idx -ServerAddresses @(${dns}) -ErrorAction SilentlyContinue
Set-NetIPInterface -InterfaceIndex $idx -NlMtuBytes ${mtu} -ErrorAction SilentlyContinue
netsh interface ipv4 set subinterface $idx mtu=${mtu} store=persistent | Out-Null

# --- Y recien ahora sacar lo que sobra --------------------------------------
# Las OTRAS direcciones del adaptador -- la APIPA 169.254.x.x que Windows se
# autoasigna cuando el DHCP falla, o la de una configuracion anterior--. La
# nuestra nunca entra en este filtro.
Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -ne '${ipAddress}' } |
    Remove-NetIPAddress -Confirm:$false -ErrorAction SilentlyContinue
${gatewayIp
    ? `# Y las defaults que apunten a otro lado. Se limpian los dos almacenes: una
# default vieja en el persistente vuelve sola en el proximo arranque.
foreach ($store in 'ActiveStore', 'PersistentStore') {
    Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -PolicyStore $store -ErrorAction SilentlyContinue |
        Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -and $_.NextHop -ne '${gatewayIp}' } |
        Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue
}`
    : ''}

# --- Verificacion -----------------------------------------------------------
${bloqueDeVerificacion({ ipAddress, gatewayIp })}
`.trim()
}

/**
 * Script de SOLO LECTURA con el mismo veredicto que el de arriba.
 *
 * Existe para no tener que aplicar la configuracion cada vez que se quiere saber
 * si esta puesta. El agente informa las direcciones IP pero no las rutas, asi
 * que la puerta de enlace no hay otra forma de averiguarla.
 */
function buildProbeScript ({ ipAddress, gatewayIp }) {
  return `
$ErrorActionPreference = 'SilentlyContinue'
${BLOQUE_ADAPTADOR}
${bloqueDeVerificacion({ ipAddress, gatewayIp })}
`.trim()
}

/** `'CIBERCP ip=1 gw=0 nh=-'` -> `{ ip: true, gateway: false, gatewayObservado: null }`. */
function leerVeredicto (out) {
  const m = VEREDICTO.exec(out || '')
  if (!m) return null
  return { ip: m[1] === '1', gateway: m[2] === '1', gatewayObservado: m[3] === '-' ? null : m[3] }
}

/**
 * Que tiene puesto el huesped ahora mismo.
 *
 * @returns {Promise<null|{ip:boolean, gateway:boolean|null, gatewayObservado:string|null}>}
 *   `null` si el agente no contesta -- no se puede saber--; `gateway: null` si
 *   contesta pero el sondeo no pudo correr.
 */
async function estadoDeRed (domain, { ipAddress, gatewayIp }, { timeoutMs = 60_000 } = {}) {
  const ifaces = await guestAgent.networkInterfaces(domain)
  if (!ifaces) return null // el agente no contesta: no se puede saber

  const ip = ifaces.some((i) => i.addresses.some((a) => a.family === 'ipv4' && a.address === ipAddress))

  // Sin gateway esperado no hay nada que sondear, y un `guest-exec` por consulta
  // no es gratis: la barra de progreso del alta pregunta cada pocos segundos.
  if (!gatewayIp) return { ip, gateway: true, gatewayObservado: null }

  const r = await guestAgent.powershell(domain, buildProbeScript({ ipAddress, gatewayIp }), { timeoutMs })
  const veredicto = r && !r.gone ? leerVeredicto(r.out) : null
  if (!veredicto) return { ip, gateway: null, gatewayObservado: null }

  // La IP la manda el agente, que la lee del sistema y no de un adaptador
  // elegido a ojo; el sondeo solo agrega la ruta.
  return { ip, gateway: veredicto.gateway, gatewayObservado: veredicto.gatewayObservado }
}

/**
 * Espera al agente, comprueba IP y puerta de enlace, y las aplica si falta
 * alguna.
 *
 * `timeoutMs` es el presupuesto TOTAL, no solo el de la espera del agente. Antes
 * cubria unicamente `waitUntilReady` y el script de PowerShell caia en el default
 * de `guestExec` (120 s), asi que el peor caso del endpoint interactivo -- que
 * pide 45 s-- eran 165 s. Es justo el caso de la VM que hay que reparar, la que
 * tarda, y detras de Cloudflare pasarse de 100 s es un 524.
 *
 * @returns {Promise<{status:'ok'|'reparada'|'sin-agente'|'fallo', detail?:string}>}
 */
async function ensureNetwork (domain, params, { timeoutMs = 420_000 } = {}) {
  const vence = Date.now() + timeoutMs

  // El tramo del script se reserva POR ADELANTADO: ver `guestAgent.splitBudget`.
  // Pasarle el presupuesto entero a `waitUntilReady` le dejaba al script el piso
  // de 5 s cuando el agente aparecia tarde -- que es exactamente el caso de la VM
  // que hay que reparar.
  const { agentMs } = guestAgent.splitBudget(timeoutMs)

  const ready = await guestAgent.waitUntilReady(domain, { timeoutMs: agentMs })
  if (!ready) return { status: 'sin-agente', detail: 'el qemu-guest-agent no respondio a tiempo' }

  // El sondeo se lleva como mucho un tercio de lo que queda: si no contesta, hay
  // que dejarle plazo al script, que es el que de verdad arregla.
  const estado = await estadoDeRed(domain, params, { timeoutMs: Math.max(15_000, Math.floor((vence - Date.now()) / 3)) })
  if (estado && estado.ip && estado.gateway) return { status: 'ok' }

  const result = await guestAgent.powershell(domain, buildConfigScript(params), { timeoutMs: Math.max(5_000, vence - Date.now()) })
  if (!result) return { status: 'fallo', detail: 'no se pudo ejecutar el script en el huesped (¿guest-exec deshabilitado?)' }
  if (result.gone) return { status: 'fallo', detail: 'la VM dejo de responder mientras se aplicaba' }

  const out = (result.out || '').trim()
  if (out.includes('SIN-ADAPTADOR')) return { status: 'fallo', detail: 'la VM no tiene un adaptador de red activo' }

  const veredicto = leerVeredicto(out)
  if (!veredicto) return { status: 'fallo', detail: out || result.err || 'salida inesperada' }
  if (!veredicto.ip) return { status: 'fallo', detail: `la IP ${params.ipAddress} no quedo aplicada` }
  if (!veredicto.gateway) {
    return {
      status: 'fallo',
      detail: `la IP quedo puesta pero la ruta por defecto hacia ${params.gatewayIp} no entro` +
        (veredicto.gatewayObservado ? ` (el huesped sale por ${veredicto.gatewayObservado})` : ' (el huesped no tiene ninguna)')
    }
  }

  return { status: 'reparada' }
}

/**
 * Version no bloqueante para el alta de VMs: el usuario no debe esperar a que
 * Windows termine de arrancar. Los errores se registran, nunca se propagan --
 * la VM ya quedo creada y esto es una reparacion oportunista.
 *
 * Presupuesto explicito de 540 s = los 420 de espera al agente MAS los 120 del
 * script, que es lo que este camino tenia antes de que `timeoutMs` pasara a ser
 * el total. No corre dentro de una peticion HTTP, asi que el techo de 100 s de
 * Cloudflare no lo alcanza y no hay por que recortarle margen: un Windows que
 * arranca lento es exactamente el caso que esto existe para reparar.
 */
function ensureNetworkInBackground (domain, params) {
  reintentar(domain, params)
    .then((r) => {
      if (r.status === 'reparada' || r.status === 'ok') console.log(`[windows-net] ${domain}: red en orden (${params.ipAddress})`)
      else console.warn(`[windows-net] ${domain}: ${r.status} -- ${r.detail}`)
    })
    .catch((err) => console.warn(`[windows-net] ${domain}: error inesperado -- ${err.message}`))
}

const dormir = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Insiste hasta que la red quede bien Y SIGA BIEN, mientras quede presupuesto.
 *
 * Dos motivos, y los dos son casos reales:
 *
 *  1. Un solo intento no alcanza. En la VM `lechona` (2026-08-09) el agente
 *     contesto a los 24 s de creada, el script corrio, **no devolvio ninguna
 *     salida** y el modulo se dio por vencido con ocho minutos de presupuesto sin
 *     usar. Windows recien arrancado es asi: el agente ya contesta pero el
 *     sistema todavia no esta en condiciones de correr un PowerShell completo.
 *
 *  2. Que haya quedado bien no significa que vaya a seguir asi. En
 *     `desarollo-lucho` (2026-08-18, Windows 10 LTSC) la primera pasada aplico
 *     todo a los 23 s y el modulo se fue conforme; nueve segundos despues
 *     cloudbase-init corrio su user-data y REINICIO la VM, y del otro lado del
 *     reinicio faltaba la ruta por defecto. El panel ya habia dicho "red en
 *     orden". Por eso una verificacion sola no cierra el caso: hace falta una
 *     segunda, del otro lado del reinicio, que confirme que sigue puesta.
 *
 * `sin-agente` NO se reintenta: `waitUntilReady` ya agoto su parte esperandolo, y
 * volver a llamar seria empezar de nuevo la misma espera.
 */
async function reintentar (domain, params, {
  totalMs = 540_000,
  esperaEntreIntentos = 20_000,
  esperaDeConfirmacion = 90_000,
  confirmaciones = 2
} = {}) {
  const vence = Date.now() + totalMs
  let ultimo = { status: 'fallo', detail: 'no se llego a intentar' }
  let seguidas = 0

  while (Date.now() < vence) {
    ultimo = await ensureNetwork(domain, params, { timeoutMs: vence - Date.now() })
    if (ultimo.status === 'sin-agente') return ultimo

    if (ultimo.status === 'ok' || ultimo.status === 'reparada') {
      // Solo cuenta la pasada que NO tuvo que tocar nada: si hubo que reparar, la
      // cuenta vuelve a empezar -- lo que se esta confirmando es que la
      // configuracion se sostiene sola, no que se aplico.
      seguidas = ultimo.status === 'ok' ? seguidas + 1 : 1
      if (seguidas >= confirmaciones) return ultimo

      const queda = vence - Date.now()
      if (queda <= esperaDeConfirmacion) return ultimo
      await dormir(esperaDeConfirmacion)
      continue
    }

    seguidas = 0
    const queda = vence - Date.now()
    if (queda <= esperaEntreIntentos) break
    console.warn(`[windows-net] ${domain}: ${ultimo.detail}; se reintenta en ${esperaEntreIntentos / 1000} s`)
    await dormir(esperaEntreIntentos)
  }

  return ultimo
}

module.exports = {
  ensureNetwork,
  bloqueDeRutas,
  ensureNetworkInBackground,
  buildConfigScript,
  buildProbeScript,
  leerVeredicto,
  estadoDeRed,
  reintentar
}
