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
 * SOLO en el alta. Nunca en cada arranque.
 * ---------------------------------------------------------------------------
 *
 * `windowsNetwork` se llama tambien en cada encendido, y para la red esta bien:
 * es idempotente contra un valor que el panel conoce y que es suyo. Para
 * credenciales seria un bug serio -- pisaria la contrasena que el usuario
 * cambio por su cuenta y le sacaria la maquina de las manos. La contrasena solo
 * se aplica en el camino de creacion, que es el unico momento en que el panel
 * tiene derecho a decidirla.
 *
 * ---------------------------------------------------------------------------
 * La contrasena no se persiste, y es a proposito
 * ---------------------------------------------------------------------------
 *
 * Viaja por argumento y vive en el closure de la promesa en vuelo; no se
 * escribe en la base ni en el log (el log dice SI se aplico, jamas el valor).
 * `secretBox` declara que el panel no guarda credenciales recuperables y eso se
 * respeta.
 *
 * El costo, asumido: si el backend se reinicia antes de que Windows termine de
 * arrancar, esa contrasena se pierde y la VM queda sin acceso por RDP. No es un
 * olvido -- es la contracara de no guardarla. El VNC del panel sigue entrando,
 * porque es out-of-band, asi que la maquina nunca queda inaccesible del todo.
 */

const guestAgent = require('./guestAgent')

/**
 * Script que deja la cuenta de administrador con la contrasena del panel.
 *
 * Es el mismo procedimiento que el user-data (`services/cloudInit.js`), aca
 * reducido a lo esencial y con dos correcciones:
 *
 *   - `Set-LocalUser -PasswordNeverExpires` en vez de `wmic`, que ya no viene en
 *     los builds recientes de Windows y ahi fallaba en silencio.
 *   - Un eco final OK/FALLO, sin el cual no habria forma de distinguir "se
 *     aplico" de "corrio y no hizo nada" -- que es precisamente el modo de falla
 *     que hizo falta este modulo.
 *
 * La contrasena se interpola entre comillas simples de PowerShell, que son
 * literales. `generateWindowsPassword` produce solo `[A-Za-z0-9]` mas el prefijo
 * `Vp` y el sufijo `#7`, asi que no puede contener una comilla simple que cierre
 * la cadena. Si algun dia cambia ese alfabeto, esto hay que revisarlo.
 */
function buildCredentialScript ({ adminUser, password }) {
  return `
$ErrorActionPreference = 'Continue'
$u = '${adminUser}'
$p = '${password}'

net user $u $p
net user $u /active:yes

Set-LocalUser -Name $u -PasswordNeverExpires $true -ErrorAction SilentlyContinue

# Comprobacion local contra la base de cuentas de la maquina: no abre sesion ni
# toca la red.
Add-Type -AssemblyName System.DirectoryServices.AccountManagement
$ctx = New-Object System.DirectoryServices.AccountManagement.PrincipalContext('Machine')
if ($ctx.ValidateCredentials($u, $p)) { Write-Output 'OK' } else { Write-Output 'FALLO' }
`.trim()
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

  const ready = await guestAgent.waitUntilReady(domain, { timeoutMs })
  if (!ready) return { status: 'sin-agente', detail: 'el qemu-guest-agent no respondio a tiempo' }

  // Piso de 5 s: si el agente contesto sobre la hora, aplicar igual vale el
  // intento. `guestExec` sondea cada 2 s, con menos no llegaria a un ciclo.
  const restante = Math.max(5_000, vence - Date.now())
  const result = await guestAgent.powershell(domain, buildCredentialScript({ adminUser, password }), { timeoutMs: restante })
  if (!result) return { status: 'fallo', detail: 'no se pudo ejecutar el script en el huesped' }

  const out = (result.out || '').trim()
  if (!out.includes('OK')) return { status: 'fallo', detail: out || result.err || 'salida inesperada' }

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
 */
function ensureCredentialsInBackground (domain, params) {
  ensureCredentials(domain, params, { timeoutMs: 540_000 })
    .then((r) => {
      if (r.status === 'aplicada') console.log(`[windows-cred] ${domain}: credenciales aplicadas por el panel`)
      else console.warn(`[windows-cred] ${domain}: ${r.status} -- ${r.detail}`)
    })
    .catch((err) => console.warn(`[windows-cred] ${domain}: error inesperado -- ${err.message}`))
}

module.exports = { ensureCredentials, ensureCredentialsInBackground, buildCredentialScript }
