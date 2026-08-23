'use strict'

/**
 * Reconciliacion de las credenciales iniciales de las VMs Windows.
 *
 * Por que existe: es el hermano de `services/windowsNetwork.js` y nace de la
 * misma falla. Cloudbase-init corre el user-data del panel con su
 * `UserDataPlugin`, y ese plugin resulto no ser confiable -- se lo vio terminar
 * en 1 segundo, con codigo 0 y sin ninguna salida, sin llegar siquiera a abrir
 * su transcript, y marcar el plugin como "ya ejecutado" para nunca reintentar.
 * El MISMO script corrido despues a mano funciona perfecto.
 *
 * Cuando eso pasa, el `net user` del user-data tampoco corre, y la contrasena
 * que el panel le mostro al usuario NUNCA existio en el huesped: el login falla
 * siempre y no hay nada que reintentar. Para la red ya se habia agregado un
 * respaldo por guest-agent; para las credenciales no habia ninguno, y esa
 * asimetria es exactamente lo que este modulo cierra.
 *
 * El canal es el qemu-guest-agent (virtio-serial), que funciona aunque la VM no
 * tenga red -- que es justo el caso a reparar, porque las dos fallas suelen
 * venir juntas.
 *
 * ---------------------------------------------------------------------------
 * NUNCA en cada arranque. Solo cuando el panel decide la contrasena.
 * ---------------------------------------------------------------------------
 *
 * `windowsNetwork` se llama tambien en cada encendido, y para la red esta bien:
 * es idempotente contra un valor que el panel conoce y que es suyo. Para
 * credenciales seria un bug serio -- pisaria la contrasena que el usuario cambio
 * por su cuenta y le sacaria la maquina de las manos.
 *
 * Los llamadores legitimos son exactamente aquellos en los que el panel TIENE
 * derecho a decidir la contrasena, y son tres:
 *
 *   1. el alta (`vmProvisioning.createVm`),
 *   2. la reinstalacion (`vmProvisioning.reinstallVm`), que instala un sistema
 *      nuevo y por lo tanto no hay ninguna contrasena del usuario que pisar,
 *   3. el reseteo explicito (`POST /vms/:id/password/reset`), que es el usuario
 *      pidiendolo.
 *
 * Lo que sigue prohibido es engancharlo a un evento del sistema -- un arranque,
 * una reconciliacion periodica-- donde nadie lo pidio.
 *
 * ---------------------------------------------------------------------------
 * La contrasena no se persiste
 * ---------------------------------------------------------------------------
 *
 * Viaja por argumento y vive en el closure de la promesa en vuelo; no se escribe
 * en la base ni en el log (el log y la columna `windows_credentials_status`
 * dicen SI se aplico, jamas el valor).
 *
 * El costo que esto tenia -- si el backend se reiniciaba antes de que Windows
 * arrancara, la contrasena se perdia y la VM quedaba sin RDP-- ya casi no
 * aparece: desde la inyeccion offline (`windowsFirstBoot.js`) la credencial se
 * escribe en el DISCO antes del primer arranque, asi que no depende de que este
 * proceso siga vivo. Este modulo quedo como respaldo y como verificacion.
 */

const db = require('../db/knex')
const guestAgent = require('./guestAgent')
const windowsAdminAccount = require('./windowsAdminAccount')

/**
 * Deja el veredicto en la fila de la VM. Nunca la contrasena: solo el resultado.
 *
 * No propaga: si la escritura falla, la reparacion de credenciales ya paso y no
 * tiene sentido tumbarla por no haber podido anotar como le fue. Se avisa por
 * consola, que es lo unico que queda.
 */
async function registrarVeredicto (vmId, { status, detail }) {
  if (!vmId) return
  try {
    const q = db('vms').where({ id: vmId })

    // `sin-agente` NO pisa a `inyectada`. Son cosas distintas: `inyectada` es un
    // hecho que el host comprobo -- escribio la credencial en el disco antes del
    // primer arranque, y Windows la va a aplicar si o si-- mientras que
    // `sin-agente` significa "no pude comprobar nada". Degradar lo primero a lo
    // segundo le mostraria al usuario una advertencia sobre una contrasena que
    // esta perfectamente puesta.
    //
    // `aplicada` y `fallo` si pisan: los dos son evidencia de adentro del
    // huesped, que es mas fuerte que la del host.
    if (status === 'sin-agente') q.whereNot('windows_credentials_status', 'inyectada')

    await q.update({
      windows_credentials_status: status,
      windows_credentials_detail: detail ? String(detail).slice(0, 255) : null,
      windows_credentials_at: db.fn.now(),
      updated_at: db.fn.now()
    })
  } catch (err) {
    console.warn(`[windows-cred] no se pudo registrar el estado de la VM ${vmId}: ${err.message}`)
  }
}

/**
 * Script que deja la cuenta de administrador con la contrasena del panel.
 *
 * Es el mismo procedimiento que el user-data (`services/cloudInit.js`), aca
 * reducido a lo esencial y con dos correcciones:
 *
 *   - `Set-LocalUser -PasswordNeverExpires` en vez de `wmic`, que ya no viene en
 *     los builds recientes de Windows y ahi fallaba en silencio.
 *   - Un eco final estructurado, sin el cual no habria forma de distinguir "se
 *     aplico" de "corrio y no hizo nada" -- que es precisamente el modo de falla
 *     que hizo falta este modulo.
 *
 * ---------------------------------------------------------------------------
 * Por que el eco informa DOS hechos y no un OK/FALLO
 * ---------------------------------------------------------------------------
 *
 * Poner la contrasena y habilitar la cuenta son cosas distintas, y en Windows 10
 * LTSC se separan de verdad: `capisp.dll::DisableAdministratorIfApplicable`
 * deshabilita la cuenta `Administrator` integrada en los SKU CLIENTE, tanto
 * durante el `sysprep /generalize` de la plantilla como en el pase `specialize`
 * del primer arranque de cada clon. Una VM puede terminar con la contrasena
 * correcta y la cuenta apagada, y el login falla igual.
 *
 * La comprobacion anterior era `PrincipalContext('Machine').ValidateCredentials`,
 * y tenia los tres problemas juntos:
 *
 *   1. Sobre una cuenta deshabilitada devuelve false aunque la contrasena este
 *      perfecta: un falso negativo garantizado en el unico caso que este modulo
 *      existe para reparar.
 *   2. El `Add-Type` de un assembly del GAC dispara verificacion Authenticode, y
 *      en un huesped recien sysprepeado SIN salida a internet -- que es el estado
 *      a reparar-- la consulta de CRL se cuelga hasta su propio timeout, comiendo
 *      el presupuesto de tiempo del modulo.
 *   3. No separa los dos hechos, que es justo lo que hay que saber.
 *
 * `Get-LocalUser` es local, instantaneo, no toca la red y responde exactamente la
 * pregunta que falta. El codigo de salida de `net user` -- y no su texto-- dice
 * si la contrasena entro: la salida esta traducida al idioma del huesped.
 *
 * La contrasena se interpola entre comillas simples de PowerShell, que son
 * literales. `generateWindowsPassword` produce solo `[A-Za-z0-9]` mas el prefijo
 * `Vp` y el sufijo `#7`, asi que no puede contener una comilla simple que cierre
 * la cadena. Si algun dia cambia ese alfabeto, esto hay que revisarlo.
 */
function buildCredentialScript ({ adminUser, password }) {
  return [
    "$ErrorActionPreference = 'Continue'",
    '',
    windowsAdminAccount.scriptDeCuentaAdmin({ adminUser, password, conInforme: true })
  ].join('\n')
}

/**
 * Espera al agente y aplica la contrasena.
 *
 * No hay pre-chequeo de idempotencia -- no se le puede preguntar al huesped "la
 * contrasena ya es esta?" sin mandarsela igual-- y no hace falta: volver a
 * setear la misma es inocuo.
 *
 * `timeoutMs` es el presupuesto TOTAL (espera del agente + script), igual que en
 * `windowsNetwork.ensureNetwork`, para que un llamador interactivo no se pase
 * del corte de 100 s de Cloudflare.
 *
 * @returns {Promise<{status:'aplicada'|'sin-agente'|'fallo', detail?:string}>}
 */
async function ensureCredentials (domain, { adminUser, password }, { timeoutMs = 420_000 } = {}) {
  const vence = Date.now() + timeoutMs

  // El tramo del script se reserva POR ADELANTADO. Ver `guestAgent.splitBudget`:
  // pasarle el presupuesto entero a `waitUntilReady` dejaba al script con 5 s
  // cuando el agente aparecia tarde, que es justo el caso de un Windows lento.
  const { agentMs } = guestAgent.splitBudget(timeoutMs)

  const ready = await guestAgent.waitUntilReady(domain, { timeoutMs: agentMs })
  if (!ready) return { status: 'sin-agente', detail: 'el qemu-guest-agent no respondio a tiempo' }

  const result = await guestAgent.powershell(domain, buildCredentialScript({ adminUser, password }), { timeoutMs: vence - Date.now() })
  if (!result) return { status: 'fallo', detail: 'el script no termino dentro del plazo' }
  if (result.gone) return { status: 'fallo', detail: 'la VM dejo de responder mientras se aplicaba' }

  const out = (result.out || '').trim()
  const marca = out.match(/CIBERCP pwd=(\d) enabled=(\d) admin=(\d)/)
  if (!marca) return { status: 'fallo', detail: out || result.err || 'salida inesperada' }

  const [, pwdOk, enabled, esAdmin] = marca
  if (pwdOk !== '1') return { status: 'fallo', detail: 'no se pudo fijar la contrasena en el huesped' }

  // El caso Windows 10 LTSC, que costo encontrar justamente porque antes no se
  // podia nombrar: la contrasena quedo puesta y la cuenta sigue apagada.
  if (enabled !== '1') {
    return { status: 'fallo', detail: 'la contrasena quedo puesta pero la cuenta sigue deshabilitada' }
  }

  // Y el tercero, que hasta ahora tampoco se podia nombrar: la cuenta entra pero
  // no manda. Sobre una plantilla en espanol el alta en el grupo se hacia por el
  // nombre `Administrators` --- que ahi se llama `Administradores` --- asi que
  // fallaba en silencio y el usuario terminaba en su maquina sin poder instalar
  // nada. Desde afuera eso no se ve como un permiso que falta: se ve como que la
  // maquina no anda.
  if (esAdmin !== '1') {
    return { status: 'fallo', detail: 'la cuenta quedo usable pero NO es administrador de la maquina' }
  }

  return { status: 'aplicada' }
}

/**
 * Version no bloqueante para el alta: el usuario no debe esperar a que Windows
 * termine de arrancar. Los errores se registran, nunca se propagan -- la VM ya
 * quedo creada y esto es una reparacion oportunista.
 *
 * Presupuesto de 540 s, el mismo que `windowsNetwork.ensureNetworkInBackground`:
 * no corre dentro de una peticion HTTP, asi que el techo de Cloudflare no lo
 * alcanza, y un Windows que arranca lento es justo el caso que esto repara.
 *
 * Las dos esperas -- esta y la de la red-- no se pisan: `waitUntilReady`
 * comparte el sondeo en vuelo por dominio y cada llamador se rinde a su plazo.
 *
 * `vmId` no es opcional por comodidad: sin el, el resultado terminaba unicamente
 * en un `console.log` que el usuario no ve, mientras el panel le mostraba la
 * contrasena como si estuviera puesta. Ver la migracion
 * `20260809000002_windows_credentials_estado`.
 */
async function reintentar (domain, params, { totalMs = 540_000, esperaEntreIntentos = 20_000 } = {}) {
  const vence = Date.now() + totalMs
  let ultimo = { status: 'fallo', detail: 'no se llego a intentar' }

  while (Date.now() < vence) {
    ultimo = await ensureCredentials(domain, params, { timeoutMs: vence - Date.now() })
    // `sin-agente` no se reintenta: `waitUntilReady` ya gasto su parte esperando.
    if (ultimo.status === 'aplicada' || ultimo.status === 'sin-agente') return ultimo
    // Tampoco se reintenta la cuenta deshabilitada: no es un problema de
    // momento, es `capisp.dll` haciendo lo suyo, y volver a correr el mismo
    // script da el mismo resultado. Lo arregla la inyeccion offline.
    if (/deshabilitada/.test(ultimo.detail || '')) return ultimo

    const queda = vence - Date.now()
    if (queda <= esperaEntreIntentos) break
    console.warn(`[windows-cred] ${domain}: ${ultimo.detail}; se reintenta en ${esperaEntreIntentos / 1000} s`)
    await new Promise((r) => setTimeout(r, esperaEntreIntentos))
  }

  return ultimo
}

function ensureCredentialsInBackground (domain, params, { vmId = null } = {}) {
  // Con reintentos, por lo mismo que la red: un Windows recien arrancado puede
  // tener el agente contestando y todavia no estar en condiciones de correr un
  // PowerShell completo. Rendirse en el primer intento desperdicia el
  // presupuesto de nueve minutos que se pidio justamente para eso.
  reintentar(domain, params)
    .then(async (r) => {
      if (r.status === 'aplicada') console.log(`[windows-cred] ${domain}: credenciales aplicadas por el panel`)
      else console.warn(`[windows-cred] ${domain}: ${r.status} -- ${r.detail}`)
      await registrarVeredicto(vmId, r)
    })
    .catch(async (err) => {
      console.warn(`[windows-cred] ${domain}: error inesperado -- ${err.message}`)
      await registrarVeredicto(vmId, { status: 'fallo', detail: `error inesperado: ${err.message}` })
    })
}

module.exports = { ensureCredentials, ensureCredentialsInBackground, buildCredentialScript, reintentar }
