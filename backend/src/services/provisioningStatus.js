'use strict'

const libvirtDomain = require('./libvirtDomain')
const guestAgent = require('./guestAgent')
const guestNetwork = require('./guestNetwork')

/**
 * Estado real del aprovisionamiento de una VM recien creada.
 *
 * La barra de progreso del panel se alimenta de aca. Cada fase se decide
 * mirando el sistema, nunca el reloj: una barra que llega al 100% mientras la
 * VM todavia no arranco es peor que no tener barra, porque el usuario cierra el
 * dialogo y se va. El relleno cosmetico DENTRO de una fase lo hace el frontend
 * con su propio reloj (ver ProvisioningDialog), que es el unico que sabe desde
 * cuando el usuario esta mirando.
 *
 * Por que no hay sondeo TCP al puerto de administracion como respaldo. El
 * motivo original era que el host no podia abrir conexiones contra sus propias
 * VMs: `INPUT -i wanip -j DROP` descartaba el SYN-ACK de vuelta. Eso se corrigio
 * el 2026-08-09 con la excepcion `ctstate RELATED,ESTABLISHED`, asi que hoy si
 * puede -- pero el respaldo sigue sin valer la pena. El caso que ayudaria es
 * `arrancando` con `guest_agent: false`, o sea una VM recien creada, que es
 * justo cuando todavia no hay servicios levantados y, en Windows, el firewall
 * esta en default-deny. Daria negativo cuando mas se lo necesita, y suma
 * latencia a cada consulta de la barra.
 *
 * Lo que si sirve como respaldo -y no es un sondeo TCP- es la resolucion ARP en
 * el bridge: si la VM contesta ARP por la IP que el panel le asigno, esa IP esta
 * puesta. Es lo mismo que `guestHasIp` averigua por el agente, pero funciona con
 * el huesped cerrado (ARP va por debajo del firewall) y sin timeout largo.
 * Todavia no esta implementado; seria el respaldo natural para separar
 * `configurando` de `lista` cuando el agente no contesta.
 */

/** Fases en orden, con el porcentaje que le corresponde a cada una. */
const PHASES = {
  creando: { percent: 10, detail: 'Clonando el disco y generando la configuracion' },
  arrancando: { percent: 30, detail: 'La VM esta encendida y arrancando el sistema' },
  configurando: { percent: 75, detail: 'El sistema arranco; aplicando IP estatica, mascara, gateway y MTU' },
  lista: { percent: 100, detail: 'La VM esta lista y responde' },
  detenida: { percent: 15, detail: 'La VM no esta encendida' }
}

/** True si el huesped ya tiene configurada la IP que el panel le asigno. */
async function guestHasIp (domain, ipAddress) {
  const ifaces = await guestAgent.networkInterfaces(domain)
  if (!ifaces) return null // el agente no contesta: no se puede saber
  return ifaces.some((i) => i.addresses.some((a) => a.family === 'ipv4' && a.address === ipAddress))
}

function baseResult (phase, extra = {}) {
  const base = PHASES[phase]
  return { phase, percent: base.percent, detail: base.detail, ready: phase === 'lista', ...extra }
}

/**
 * Veredicto de la reconciliacion de credenciales, para las VMs Windows.
 *
 * Viaja con el progreso porque es el unico momento en que el usuario tiene la
 * contrasena delante. Que la VM este `lista` y la credencial haya fallado son
 * dos cosas distintas, y antes la segunda solo existia en `journalctl`: el panel
 * mostraba la contrasena igual, el usuario la anotaba, y despues no entraba.
 */
function credentialsOf (vm) {
  if (!vm.windows_credentials_status) return null
  return {
    status: vm.windows_credentials_status,
    detail: vm.windows_credentials_detail || null,
    at: vm.windows_credentials_at || null
  }
}

/**
 * @param {object} vm fila de `vms` con al menos `name`, `ip_address` y `private_ip`
 */
async function status (vm) {
  const credentials = credentialsOf(vm)
  const result = (phase, extra = {}) => baseResult(phase, { ...extra, ...(credentials ? { credentials } : {}) })

  const state = await libvirtDomain.domainState(vm.name).catch(() => null)

  // Todavia no existe el dominio en libvirt: el alta sigue en curso.
  if (!state) return result('creando', { guest_agent: false })

  // Con una operacion del panel en curso, el estado de libvirt es transitorio y
  // no describe nada: durante una reinstalacion el dominio queda apagado unos
  // segundos porque se le esta cambiando el disco por debajo. Informar
  // "detenida" ahi haria retroceder la barra y mostrar un cartel de "la VM
  // figura apagada" en medio de una operacion que va bien. La fila manda sobre
  // el hipervisor mientras el panel tiene el lock.
  if (state !== 'running' && vm.last_known_state === 'provisioning') {
    return result('creando', { guest_agent: false })
  }

  if (state !== 'running') return result('detenida', { guest_agent: false, detail: `La VM esta en estado "${state}"` })

  const agentUp = await guestAgent.isResponsive(vm.name).catch(() => false)

  // Sin agente el panel no tiene ninguna forma de mirar adentro del huesped (ver
  // la nota del encabezado sobre el sondeo TCP). Se informa como tal en vez de
  // adivinar: el frontend avisa que no se puede confirmar automaticamente.
  if (!agentUp) return result('arrancando', { guest_agent: false })

  // Con agente vivo el sistema ya arranco. Falta saber si la red quedo puesta.
  //
  // Se comprueba la IP QUE VA ADENTRO DEL HUESPED, que es SIEMPRE la privada --
  // la publica vive en el host y es solo un DNAT, nunca se le configura al
  // huesped. La precedencia es la misma que la de `shape().guest_ip` en
  // routes/vms.js; tiene que serlo, porque preguntan lo mismo.
  //
  // Estaba al reves (`ip_address || private_ip`), y `ip_address` es la PUBLICA:
  // toda VM creada con IP publica preguntaba por una direccion que el huesped no
  // iba a tener nunca, asi que `guestHasIp` daba false para siempre. La barra se
  // quedaba clavada en "configurando" al 95%, el dialogo no se cerraba solo y el
  // panel avisaba que "estaba tardando mas de lo normal" sobre una VM que ya
  // estaba lista hacia rato.
  const expectedIp = vm.private_ip || vm.ip_address
  if (!expectedIp) return result('lista', { guest_agent: true, detail: 'La VM arranco y responde' })

  const hasIp = await guestHasIp(vm.name, expectedIp)
  if (hasIp !== true) return result('configurando', { guest_agent: true })

  // La IP sola NO alcanza para decir "lista". La VM «desarollo-lucho»
  // (2026-08-18, Windows 10 LTSC) arranco con su IP y sin ruta por defecto -- el
  // reinicio de cloudbase-init se llevo la que el panel le habia puesto-- y como
  // aca solo se miraba la direccion, el panel la dio por lista y el usuario
  // descubrio que no tenia internet. El detalle esta en services/windowsNetwork.js.
  //
  // El sondeo cuesta un `guest-exec`, asi que se hace SOLO en este punto: con la
  // IP ya adentro, o sea una vez por alta y en el ultimo tramo.
  const gatewayIp = guestNetwork.gatewayDelHuesped({
    privateIp: vm.private_ip, gateway: vm.gateway, bridgeGateway: vm.bridge_gateway
  })
  // Sin gateway conocido no hay nada que comprobar, y sin saber que sistema tiene
  // no hay con que: el sondeo es un script distinto en cada familia.
  if (!gatewayIp || (vm.os_family !== 'windows' && vm.os_family !== 'linux')) {
    return result('lista', { guest_agent: true })
  }

  const estado = await guestNetwork.estadoDeRed(
    vm.name, vm.os_family, { ipAddress: expectedIp, gatewayIp }, { timeoutMs: 20_000 }
  ).catch(() => null)

  // Solo un `false` -- "mire y no esta"-- frena la barra. Un `null` es "no se
  // pudo saber", y eso no puede dejar el alta clavada en configurando para
  // siempre: se informa lista, como antes de que este sondeo existiera.
  if (estado && estado.gateway === false) {
    return result('configurando', {
      guest_agent: true,
      detail: `La IP ya esta puesta; falta la puerta de enlace (${gatewayIp})`
    })
  }

  return result('lista', { guest_agent: true })
}

module.exports = { status, guestHasIp }
