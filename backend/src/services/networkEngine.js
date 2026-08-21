'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const db = require('../db/knex')
const config = require('../config')
const nftGenerator = require('./nftGenerator')
const nftApply = require('./nftApply')
const networkSettings = require('./networkSettings')
const libvirtDomain = require('./libvirtDomain')

const exec = promisify(execFile)

/**
 * El unico camino por el que el ciber escribe en el firewall del host.
 *
 * Aplica SIEMPRE el ruleset completo, nunca incremental. En el panel de hosting
 * eso era una decision de costo -- regenerar decenas de reglas era instantaneo y
 * evitaba drift --; aca es casi gratis, porque el ruleset no crece con la
 * cantidad de sesiones: son las mismas seis reglas con una VM o con cuarenta.
 * Ver la cabecera de `nftGenerator`.
 */

async function loadState () {
  const bridges = await db('network_bridges').select('*')
  const settings = await db('network_settings').where({ id: 1 }).first()
  // El perfil se resuelve UNA sola vez por sync y viaja como dato: el generador
  // es una funcion pura y esa es la unica razon por la que se puede probar sin
  // un host de por medio.
  return { bridges, perfil: networkSettings.perfilDesde(settings) }
}

async function syncAllRules () {
  const state = await loadState()
  const text = nftGenerator.buildRulesetText({ tableName: config.network.nftTableName, ...state })
  await nftApply.applyRuleset(text)
  return state
}

/**
 * Borra entradas de conntrack.
 *
 * Existe porque una regla de nftables solo decide sobre conexiones NUEVAS: lo
 * que ya estaba abierto lo sigue dejando pasar `ct state established,related
 * accept`, asi que un cambio de reglas "parece que no hizo nada" hasta que el
 * flujo viejo se muere solo.
 *
 * En el ciber su trabajo es otro y mas importante: **cuando se libera una IP
 * privada para dársela a la sesión siguiente**. Las VMs se reciclan cada pocos
 * minutos y `privateIpAllocator` reparte direcciones de un rango chico, asi que
 * un flujo saliente de larga vida del inquilino anterior puede seguir vivo en
 * conntrack cuando la IP se reasigna -- y sus respuestas caerian adentro de la
 * maquina de otra persona.
 */
async function flushConntrack (...selectores) {
  try {
    await exec('conntrack', ['-D', ...selectores])
  } catch (err) {
    // `conntrack -D` sale con codigo 1 cuando no habia nada que borrar: es el
    // caso normal, no un error.
    if (!/0 flow entries/i.test(String(err.stderr || err.message))) {
      console.warn(`[network] no se pudo limpiar conntrack ${selectores.join(' ')}: ${err.message}`)
    }
  }
}

/**
 * Comprueba que ninguna VM haya quedado sin `<port isolated='yes'/>`.
 *
 * Es la vigilancia de la UNICA invariante de red que le queda al ciber: que una
 * PC no alcance a otra. Importa porque el aislamiento tiene dos capas y la que
 * de verdad actua es esta: sin el atributo, el trafico entre dos VMs del mismo
 * bridge se resuelve dentro del switch virtual y nunca pasa por el hook
 * `forward`, asi que el `drop` del ruleset sigue **escrito** pero deja de
 * aplicarse. Desde afuera las dos situaciones se ven identicas, y ese es el
 * problema: es una falla que no se nota.
 *
 * Devuelve avisos y NO corrige. Sacar y poner el atributo pide `virsh edit` y
 * posiblemente reiniciar la maquina, o sea interrumpirle la sesion a alguien que
 * esta usandola: es una decision de una persona, no de un barrido.
 */
async function auditIsolation () {
  const natVms = await db('vms')
    .join('network_bridges', 'network_bridges.id', 'vms.network_bridge_id')
    .where('network_bridges.mode', 'nat_shared')
    .whereNotNull('vms.private_ip')
    .select('vms.name')

  const avisos = []
  for (const vm of natVms) {
    let xml
    try {
      xml = await libvirtDomain.runVirsh(['dumpxml', vm.name])
    } catch {
      // El dominio puede no existir todavia (alta en curso) o estar siendo
      // borrado. No es un hallazgo, es una carrera.
      continue
    }
    if (!/<port[^>]*isolated=['"]yes['"]/.test(xml)) {
      avisos.push(`${vm.name} esta en NAT pero su interfaz NO tiene <port isolated='yes'/>: el firewall entre VMs no se le aplica`)
    }
  }
  return avisos
}

module.exports = {
  syncAllRules,
  flushConntrack,
  auditIsolation
}
