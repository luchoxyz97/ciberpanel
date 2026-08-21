'use strict'

const db = require('../db/knex')

/**
 * La configuracion de red del ciber, que es casi ninguna.
 *
 * El panel de hosting tenia dos topologias --proveedor, con un pool de IPs
 * publicas y salida por un tunel; laboratorio, con masquerade por la NIC de la
 * casa-- y `perfilDesde` era la bifurcacion que las resolvia. El ciber tiene una
 * sola: **una NAT, ninguna direccion publica, ningun puerto publicado**. Con eso
 * el perfil se reduce a una sola pregunta.
 *
 * ------------------------------------------------------------------------
 * POR QUE SOBREVIVE LA MARCA Y NO EL RESTO
 * ------------------------------------------------------------------------
 *
 * `usaRuteoPorMarca` es lo unico que queda, y no es un residuo: dice si la
 * salida a internet de este host es la ruta por defecto o hay que marcarla para
 * que tome otra tabla. En el host de hoy la salida va por un tunel al que se
 * llega con `fwmark 1 -> tabla 100`, asi que sin la marca las VMs tienen NAT y
 * no tienen internet -- un sintoma que se lee como "el masquerade no anda" y
 * manda a buscar el problema al lado equivocado.
 *
 * Si el ciber alguna vez sale directo por la NIC, se apaga y listo. Es una
 * decision del host, no del producto, y por eso vive en la base y no en el .env:
 * cambiarla no puede pedir un despliegue.
 */

/** Cache corto: es un dato que casi no cambia y se lee en cada sync. */
const SETTINGS_TTL_MS = 60_000
let settingsCache = null
let settingsCacheAt = 0

async function getSettings (trx = db) {
  const ahora = Date.now()
  if (settingsCache && ahora - settingsCacheAt < SETTINGS_TTL_MS) return settingsCache
  settingsCache = await trx('network_settings').where({ id: 1 }).first()
  settingsCacheAt = ahora
  return settingsCache
}

function invalidateSettings () {
  settingsCache = null
  settingsCacheAt = 0
}

/**
 * Resuelve el perfil de red a partir de la fila de ajustes.
 *
 * Sin fila devuelve el default y no lanza: `loadState` la lee con un `.first()`
 * que puede volver vacio en una base a medio migrar, y reventar ahi dejaria al
 * motor de red sin poder aplicar ni una regla -- peor que asumir el default.
 */
function perfilDesde (s) {
  s = s || {}
  return {
    // El default es `true` porque es lo que necesita el host actual. Un default
    // que deja las VMs sin internet seria un default que nadie descubre hasta
    // que un cliente se queja.
    usaRuteoPorMarca: s.uses_mark_routing === undefined || s.uses_mark_routing === null
      ? true
      : Boolean(s.uses_mark_routing)
  }
}

async function getPerfilDeRed (trx = db) {
  return perfilDesde(await getSettings(trx))
}

module.exports = {
  getSettings,
  invalidateSettings,
  perfilDesde,
  getPerfilDeRed
}
