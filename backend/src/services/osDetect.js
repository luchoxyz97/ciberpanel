'use strict'

/**
 * Determina que sistema operativo corre una VM y, en consecuencia, por donde
 * se administra: SSH (22) o RDP (3389).
 *
 * Antes esto se deducia de `os_templates.os_family`, lo que fallaba en las dos
 * situaciones mas comunes: las VMs adoptadas no tienen plantilla, y una VM
 * creada desde una plantilla Linux puede haber sido reinstalada por dentro.
 * El resultado era el panel ofreciendo "Descargar .rdp" contra un huesped
 * Linux -> el cliente RDP mostraba un error de autenticacion enganoso.
 *
 * Estrategia, de mas a menos confiable:
 *   1. qemu-guest-agent: lo dice el propio huesped, no se discute.
 *   2. La familia de la plantilla de origen, si la hay.
 *
 * Hubo un nivel intermedio que sondeaba TCP 3389/22 desde el host. Se saco
 * porque la regla `iptables INPUT -i wanip -j DROP` descartaba el SYN-ACK de
 * vuelta y el sondeo SIEMPRE daba negativo. Eso ya no es cierto: el 2026-08-09
 * se le agrego la excepcion `ctstate RELATED,ESTABLISHED`, y hoy el host llega
 * a sus VMs (`wanip` es un bridge, la VM esta a un salto L2).
 *
 * Aun asi NO hay que reponerlo, por dos razones que no tienen nada que ver con
 * el firewall del host:
 *
 *   - El puerto no dice el SO. Windows trae OpenSSH y Linux corre xrdp, asi que
 *     ni 22 implica Linux ni 3389 implica Windows. El mailserver del panel es el
 *     contraejemplo a mano: es Linux y su 22 da "connection refused".
 *   - Lo que filtra es el firewall DE ADENTRO del huesped, no el del panel (el
 *     trafico que origina el host va por OUTPUT al bridge y ni toca la cadena
 *     forward de `inet vpscp`). Un huesped con default-deny se ve identico a uno
 *     con otro SO, o sea que un negativo no informa nada.
 *
 * Para saber si un servicio de una VM esta arriba, preguntarle al guest agent o
 * probar desde fuera del host.
 */

const db = require('../db/knex')
const guestAgent = require('./guestAgent')

const SSH_PORT = 22
const RDP_PORT = 3389

/**
 * Detecta el SO de una VM sin escribir en la base.
 * @param {object} vm - fila de `vms` (necesita name)
 * @param {'linux'|'windows'|null} templateFamily - familia de la plantilla de origen
 * @returns {Promise<{family:string, name:string|null, remotePort:number|null, source:string}>}
 */
async function detect (vm, templateFamily = null) {
  // 1. Guest agent -- la fuente de verdad cuando esta disponible.
  const info = await guestAgent.osInfo(vm.name)
  if (info) {
    return {
      family: info.family,
      name: info.name,
      remotePort: info.family === 'windows' ? RDP_PORT : SSH_PORT,
      source: 'guest-agent'
    }
  }

  // 2. La plantilla de origen.
  if (templateFamily) {
    return {
      family: templateFamily,
      name: null,
      remotePort: templateFamily === 'windows' ? RDP_PORT : SSH_PORT,
      source: 'template'
    }
  }

  return { family: 'unknown', name: null, remotePort: null, source: 'none' }
}

/**
 * Detecta y persiste en `vms`. Solo pisa `os_name` si se obtuvo uno nuevo, para
 * no borrar un nombre bueno detectado antes cuando ahora solo hubo sondeo.
 */
async function detectAndPersist (vm, templateFamily = null) {
  const result = await detect(vm, templateFamily)
  if (result.family === 'unknown') return result

  const patch = {
    os_family: result.family,
    remote_port: result.remotePort,
    os_detected_at: db.fn.now(),
    updated_at: db.fn.now()
  }
  if (result.name) patch.os_name = result.name

  await db('vms').where({ id: vm.id }).update(patch)
  return result
}

module.exports = { detect, detectAndPersist, SSH_PORT, RDP_PORT }
