'use strict'

const libvirtDomain = require('./libvirtDomain')
const guestAgent = require('./guestAgent')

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

function result (phase, extra = {}) {
  const base = PHASES[phase]
  return { phase, percent: base.percent, detail: base.detail, ready: phase === 'lista', ...extra }
}

/**
 * @param {object} vm fila de `vms` con al menos `name`, `ip_address` y `private_ip`
 */
async function status (vm) {
  const state = await libvirtDomain.domainState(vm.name).catch(() => null)

  // Todavia no existe el dominio en libvirt: el alta sigue en curso.
  if (!state) return result('creando', { guest_agent: false })
  if (state !== 'running') return result('detenida', { guest_agent: false, detail: `La VM esta en estado "${state}"` })

  const agentUp = await guestAgent.isResponsive(vm.name).catch(() => false)

  // Sin agente el panel no tiene ninguna forma de mirar adentro del huesped (ver
  // la nota del encabezado sobre el sondeo TCP). Se informa como tal en vez de
  // adivinar: el frontend avisa que no se puede confirmar automaticamente.
  if (!agentUp) return result('arrancando', { guest_agent: false })

  // Con agente vivo el sistema ya arranco. Falta saber si la red quedo puesta.
  //
  // Se comprueba la IP EFECTIVA, sea publica o privada. Antes, una VM sin
  // `ip_address` se daba por lista apenas contestaba el agente: cuando el NAT no
  // se usaba eso no molestaba a nadie, pero ahora es el modo por defecto y la
  // barra llegaba al 100% sobre una VM que todavia podia no tener red -- que es
  // exactamente lo que la fase "configurando" existe para mostrar.
  const expectedIp = vm.ip_address || vm.private_ip
  if (!expectedIp) return result('lista', { guest_agent: true, detail: 'La VM arranco y responde' })

  const hasIp = await guestHasIp(vm.name, expectedIp)
  if (hasIp === true) return result('lista', { guest_agent: true })
  return result('configurando', { guest_agent: true })
}

module.exports = { status, guestHasIp }
