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
 *   1. qemu-guest-agent: lo dice el sistema que esta CORRIENDO, no se discute.
 *   2. El disco, con `virt-inspector`: lo que esta INSTALADO. No es lo mismo --
 *      un disco puede tener dos sistemas y arrancar uno -- pero es una respuesta
 *      real y no necesita que el huesped colabore.
 *   3. La familia de la plantilla de origen, si la hay.
 *
 * El canal del disco se agrego para las VMs VACIAS: una maquina a la que alguien
 * le instala un sistema a mano desde un ISO no trae el guest agent (las imagenes
 * cloud si, por eso alcanzaba antes) y tampoco tiene plantilla de la cual
 * deducir. Sin ese canal se quedaba en `unknown` para siempre, y con eso sin
 * puerto de acceso publicado, con el reseteo de contrasena asumiendo Linux y sin
 * forma de reconfigurarle la red.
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
const osInspect = require('./osInspect')
const networkEngine = require('./networkEngine')

const SSH_PORT = 22
const RDP_PORT = 3389

/**
 * Detecta el SO de una VM sin escribir en la base.
 * @param {object} vm - fila de `vms` (necesita name)
 * @param {'linux'|'windows'|null} templateFamily - familia de la plantilla de origen
 * @returns {Promise<{family:string, name:string|null, remotePort:number|null, source:string}>}
 */
async function detect (vm, templateFamily = null) {
  const puerto = (familia) => (familia === 'windows' ? RDP_PORT : SSH_PORT)

  // 1. Guest agent -- la fuente de verdad cuando esta disponible. Va primero
  // aunque el disco tambien pueda contestar: el agente dice lo que esta
  // CORRIENDO y ademas no toca el disco, asi que sirve con la VM encendida.
  const info = await guestAgent.osInfo(vm.name)
  if (info) {
    return {
      family: info.family,
      name: info.name,
      variant: null,
      windowsBranch: null,
      remotePort: puerto(info.family),
      source: 'guest-agent'
    }
  }

  // 2. El disco. Es lo que resuelve la VM instalada a mano: no necesita nada
  // adentro del huesped.
  const enDisco = await osInspect.inspect(vm.name)
  if (enDisco) {
    return {
      family: enDisco.family,
      name: enDisco.name,
      variant: enDisco.variant,
      windowsBranch: enDisco.windowsBranch,
      remotePort: puerto(enDisco.family),
      source: 'disk'
    }
  }

  // 3. La plantilla de origen.
  if (templateFamily) {
    return {
      family: templateFamily,
      name: null,
      variant: null,
      windowsBranch: null,
      remotePort: puerto(templateFamily),
      source: 'template'
    }
  }

  return { family: 'unknown', name: null, variant: null, windowsBranch: null, remotePort: null, source: 'none' }
}

/**
 * Detecta y persiste en `vms`. Solo pisa `os_name` si se obtuvo uno nuevo, para
 * no borrar un nombre bueno detectado antes cuando ahora solo hubo sondeo.
 */
async function detectAndPersist (vm, templateFamily = null, trx = db) {
  const result = await detect(vm, templateFamily)
  if (result.family === 'unknown') return result

  // Que esta VM pase de "no se que tiene" a "tiene un sistema". Es la transicion
  // que habilita todo lo demas, y por eso se calcula ANTES del update.
  const recienInstalada = vm.os_family === 'unknown' && result.family !== 'unknown'

  const patch = {
    os_family: result.family,
    remote_port: result.remotePort,
    os_detected_at: trx.fn.now(),
    os_detected_source: result.source,
    updated_at: trx.fn.now()
  }
  if (result.name) patch.os_name = result.name
  // Solo se pisan si el canal los trajo: el guest agent no reporta ni variante
  // ni rama, y borrar lo que leyo el disco porque despues contesto el agente
  // seria perder informacion buena.
  if (result.variant) patch.os_variant = result.variant
  if (result.windowsBranch) patch.windows_branch = result.windowsBranch

  await trx('vms').where({ id: vm.id }).update(patch)

  // El puerto de acceso que nadie abria.
  //
  // El alta saltea `provisionDefaultPorts` en las VMs vacias, con el comentario
  // de que "se abre despues, cuando `detect-os` confirme que hay algo
  // instalado". Ese despues no existia: se instalaba Windows, se detectaba, y el
  // 3389 no se publicaba nunca -- habia que abrirlo a mano desde Puertos.
  //
  // Se llama solo en la transicion, no en cada redeteccion: `provisionDefaultPorts`
  // ya es idempotente (no duplica si hay forward de acceso), pero llamarlo de mas
  // haria trabajo y un `syncAllRules` por cada clic del boton.
  //
  // Devuelve `null` solo si la VM no tiene IP publica, asi que decide el.
  // Best-effort: la deteccion ya quedo guardada y es lo que se pidio; si esto
  // falla se avisa en la respuesta y el puerto se abre a mano.
  if (recienInstalada) {
    try {
      result.accessPort = await networkEngine.provisionDefaultPorts(vm.id, { os: result.family })
    } catch (err) {
      result.accessPortError = err.message
      console.warn(`[os-detect] ${vm.name}: no se pudo publicar el puerto de acceso -- ${err.message}`)
    }
  }

  return result
}

module.exports = { detect, detectAndPersist, SSH_PORT, RDP_PORT }
