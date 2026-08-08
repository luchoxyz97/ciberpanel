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
 * Es idempotente: si la IP ya esta puesta, no hace nada.
 */

const guestAgent = require('./guestAgent')

/**
 * Script que deja la interfaz con IP estatica, ruta on-link y MTU.
 * Es el mismo procedimiento que el user-data, aca reducido a lo esencial.
 */
function buildConfigScript ({ ipAddress, prefixLen, gatewayIp, mtu, dnsServers }) {
  const dns = dnsServers.map((d) => `'${d}'`).join(',')
  return `
$ErrorActionPreference = 'Continue'
$nic = Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
if (-not $nic) { Write-Output 'SIN-ADAPTADOR'; exit 1 }
$idx = $nic.ifIndex

Set-NetIPInterface -InterfaceIndex $idx -Dhcp Disabled -ErrorAction SilentlyContinue
Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Remove-NetIPAddress -Confirm:$false -ErrorAction SilentlyContinue
Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' } |
    Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue

New-NetIPAddress -InterfaceIndex $idx -IPAddress '${ipAddress}' -PrefixLength ${prefixLen} -ErrorAction SilentlyContinue | Out-Null
${gatewayIp
    ? `New-NetRoute -InterfaceIndex $idx -DestinationPrefix '${gatewayIp}/32' -NextHop '0.0.0.0' -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
New-NetRoute -InterfaceIndex $idx -DestinationPrefix '0.0.0.0/0' -NextHop '${gatewayIp}' -Confirm:$false -ErrorAction SilentlyContinue | Out-Null`
    : ''}
Set-DnsClientServerAddress -InterfaceIndex $idx -ServerAddresses @(${dns}) -ErrorAction SilentlyContinue
Set-NetIPInterface -InterfaceIndex $idx -NlMtuBytes ${mtu} -ErrorAction SilentlyContinue
netsh interface ipv4 set subinterface $idx mtu=${mtu} store=persistent | Out-Null

if (Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
    Where-Object { $_.IPAddress -eq '${ipAddress}' }) { Write-Output 'OK' } else { Write-Output 'FALLO' }
`.trim()
}

/** True si el huesped ya tiene puesta la IP esperada. */
async function hasExpectedIp (domain, ipAddress) {
  const ifaces = await guestAgent.networkInterfaces(domain)
  if (!ifaces) return null // el agente no contesta: no se puede saber
  return ifaces.some((i) => i.addresses.some((a) => a.family === 'ipv4' && a.address === ipAddress))
}

/**
 * Espera al agente, comprueba la IP y la aplica si falta.
 *
 * @returns {Promise<{status:'ok'|'reparada'|'sin-agente'|'fallo', detail?:string}>}
 */
async function ensureNetwork (domain, params, { timeoutMs = 420_000 } = {}) {
  const ready = await guestAgent.waitUntilReady(domain, { timeoutMs })
  if (!ready) return { status: 'sin-agente', detail: 'el qemu-guest-agent no respondio a tiempo' }

  if (await hasExpectedIp(domain, params.ipAddress)) return { status: 'ok' }

  const result = await guestAgent.powershell(domain, buildConfigScript(params))
  if (!result) return { status: 'fallo', detail: 'no se pudo ejecutar el script en el huesped' }

  const out = (result.out || '').trim()
  if (out.includes('SIN-ADAPTADOR')) return { status: 'fallo', detail: 'la VM no tiene un adaptador de red activo' }
  if (!out.includes('OK')) return { status: 'fallo', detail: out || result.err || 'salida inesperada' }

  return { status: 'reparada' }
}

/**
 * Version no bloqueante para el alta de VMs: el usuario no debe esperar a que
 * Windows termine de arrancar. Los errores se registran, nunca se propagan --
 * la VM ya quedo creada y esto es una reparacion oportunista.
 */
function ensureNetworkInBackground (domain, params) {
  ensureNetwork(domain, params)
    .then((r) => {
      if (r.status === 'reparada') console.log(`[windows-net] ${domain}: red reparada por el panel (${params.ipAddress})`)
      else if (r.status !== 'ok') console.warn(`[windows-net] ${domain}: ${r.status} -- ${r.detail}`)
    })
    .catch((err) => console.warn(`[windows-net] ${domain}: error inesperado -- ${err.message}`))
}

module.exports = { ensureNetwork, ensureNetworkInBackground, buildConfigScript, hasExpectedIp }
