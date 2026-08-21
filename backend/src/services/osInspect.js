'use strict'

const { execFile } = require('node:child_process')

const config = require('../config')

/**
 * Detecta el sistema operativo LEYENDO EL DISCO, sin que el huesped colabore.
 *
 * ------------------------------------------------------------------------
 * POR QUE HACE FALTA
 * ------------------------------------------------------------------------
 *
 * `osDetect` tenia un solo canal real: el qemu-guest-agent. Eso alcanza para las
 * VMs que nacen de una plantilla, porque las imagenes cloud traen el agente
 * puesto. Pero una VM VACIA a la que alguien le instala un sistema a mano desde
 * un ISO no lo trae -- comprobado: la VM de prueba responde
 * "QEMU guest agent is not connected"-- y entonces se quedaba en `unknown` para
 * siempre, sin puerto de acceso, con el reseteo de contrasena asumiendo Linux y
 * sin forma de reconfigurarle la red.
 *
 * `virt-inspector` monta el disco de solo lectura y reporta que hay adentro. Es
 * parte de libguestfs, que YA es dependencia de produccion de este panel:
 * `windowsFirstBoot.js` y `linuxCredentials.js` usan `guestfish -i`, y ese `-i`
 * corre exactamente esta misma inspeccion -- solo que para saber donde montar, y
 * el resultado se tiraba.
 *
 * Medido sobre una VM real: 3 segundos.
 *
 * ------------------------------------------------------------------------
 * LA VM DEBERIA ESTAR APAGADA
 * ------------------------------------------------------------------------
 *
 * Se puede inspeccionar una encendida -- libvirt da acceso de lectura y no se
 * escribe nada -- pero se esta leyendo un disco que alguien esta escribiendo, y
 * un filesystem a medio sincronizar puede dar un resultado incompleto. Por eso
 * `osDetect` prueba PRIMERO el agente: si la VM esta encendida y el agente
 * contesta, esa respuesta es mejor que esta y no hace falta tocar el disco.
 *
 * Se usa `-d <dominio>` y NO `-a <ruta>`: con la VM encendida, abrir el qcow2
 * por ruta choca contra el lock de escritura de QEMU y falla
 * ("Failed to get shared write lock"). Por el dominio, libvirt lo resuelve.
 */

// Mas generoso que el de virsh: hay que levantar el appliance de libguestfs y
// montar filesystems. Medido en 3 s sobre una VM chica, pero un disco grande con
// varios volumenes logicos tarda mas, y quedarse corto seria reportar "no hay
// sistema operativo" sobre una VM que si lo tiene.
const INSPECT_TIMEOUT_MS = 120_000

function runInspector (domain, { conAplicaciones = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      'virt-inspector',
      [
        '-c', config.infra.libvirtUri, '-d', domain,
        // El listado de aplicaciones cuesta leer la base de paquetes entera
        // (dpkg/rpm, o las claves de desinstalacion del registro en Windows), asi
        // que se pide SOLO cuando alguien lo va a mirar: hoy, el preflight de
        // publicacion de plantillas, que necesita saber si adentro hay
        // cloud-init, cloudbase-init y el guest agent.
        ...(conAplicaciones ? [] : ['--no-applications']),
        '--no-icon'
      ],
      { timeout: INSPECT_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error(`virt-inspector ${domain} fallo: ${String(stderr || err.message).trim()}`))
        resolve(stdout)
      }
    )
  })
}

/** Primer valor de una etiqueta simple. Devuelve null si no esta. */
function campo (xml, etiqueta) {
  const m = xml.match(new RegExp(`<${etiqueta}>([^<]*)</${etiqueta}>`))
  return m ? m[1].trim() : null
}

/**
 * Traduce la salida de `virt-inspector` al vocabulario del panel.
 *
 * Se parsea con expresiones regulares y no con un parser de XML por lo mismo que
 * `libvirtDomain.extractName`: no hay ninguno entre las dependencias y no se
 * justifica agregar uno para leer seis etiquetas planas sin atributos ni
 * anidamiento.
 *
 * Exportada aparte de `inspect` para poder probarla contra una salida real
 * guardada como fixture, sin libguestfs ni una VM de por medio.
 */
function parseInspectorXml (xml) {
  if (!xml || !xml.includes('<operatingsystem>')) return null

  const name = campo(xml, 'name')
  if (!name) return null

  const esWindows = name.toLowerCase() === 'windows'
  const distro = campo(xml, 'distro')
  const major = campo(xml, 'major_version')
  const minor = campo(xml, 'minor_version')
  const productName = campo(xml, 'product_name')

  // `product_variant` solo lo emite para Windows, y es exactamente la rama que
  // `os_templates.windows_branch` venia declarando a mano.
  const variant = campo(xml, 'product_variant')
  const rama = esWindows && variant ? variant.toLowerCase() : null

  return {
    family: esWindows ? 'windows' : 'linux',
    // El nombre lindo si lo hay; si no, se arma uno con lo que haya en vez de
    // devolver null y perder el dato.
    name: productName || [distro, major && minor ? `${major}.${minor}` : major].filter(Boolean).join(' ') || null,
    // `distro` usa el mismo vocabulario que `os_templates.os_variant`
    // (`ubuntu`, `debian`...). En Windows viene `windows`, que no aporta: ahi se
    // prefiere quedarse sin variante antes que guardar una palabra vacia.
    variant: esWindows ? null : (distro || null),
    windowsBranch: rama === 'client' || rama === 'server' ? rama : null,
    hostname: campo(xml, 'hostname') || null
  }
}

/**
 * Nombres de los paquetes instalados, en minusculas.
 *
 * Se devuelven crudos y sin interpretar: quien pregunta es el que sabe que esta
 * buscando. En Linux son nombres de paquete (`cloud-init`, `qemu-guest-agent`) y
 * en Windows los nombres de las entradas de desinstalacion del registro
 * (`Cloudbase-Init`, `Virtio-win-driver-installer`), asi que la comparacion util
 * es por SUBCADENA y no por igualdad.
 */
function parseAplicaciones (xml) {
  if (!xml) return []
  return [...xml.matchAll(/<application>[\s\S]*?<name>([^<]*)<\/name>/g)]
    .map((m) => m[1].trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Inspecciona el disco de una VM. Devuelve `null` -- y no lanza -- cuando no hay
 * sistema operativo que encontrar, que es el caso normal de una VM recien creada
 * y todavia vacia: eso no es un error, es la respuesta.
 */
async function inspect (domain, { conAplicaciones = false } = {}) {
  let xml
  try {
    xml = await runInspector(domain, { conAplicaciones })
  } catch (err) {
    console.warn(`[os-inspect] ${domain}: no se pudo inspeccionar el disco -- ${err.message}`)
    return null
  }
  const base = parseInspectorXml(xml)
  if (!base) return null
  return conAplicaciones ? { ...base, aplicaciones: parseAplicaciones(xml) } : base
}

module.exports = { inspect, parseInspectorXml, parseAplicaciones }
