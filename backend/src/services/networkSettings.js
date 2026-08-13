'use strict'

const db = require('../db/knex')
const { ApiError } = require('../utils/errors')

/**
 * Fila unica de configuracion global de red, y la puerta de la oferta de IP
 * publica dedicada.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO VA ADENTRO DE trialAccounts.assertPuedeTomarIpPublica
 * ------------------------------------------------------------------------
 *
 * Las dos funciones frenan lo mismo, pero contestan preguntas distintas:
 *
 *   trialAccounts  ->  "¿esta CUENTA puede tomar una publica?"  (es del usuario)
 *   esta de aca    ->  "¿el PANEL esta ofreciendo alguna?"      (es del operador)
 *
 * Fusionarlas produciria el mensaje equivocado: le diria "tu cuenta todavia no
 * compro creditos" a un cliente que pago, cuando lo que pasa es que el operador
 * se quedo sin direcciones. Ese usuario se pondria a comprar creditos para
 * desbloquear algo que no se desbloquea comprando. Ademas obligaria a
 * `trialAccounts` -- que hoy solo sabe de `users`-- a conocer la configuracion
 * de red.
 *
 * Por eso son dos asserts hermanos, y en los dos choke points se llama primero a
 * este: cuando los dos motivos aplican, el que no depende del usuario es el que
 * hay que contarle, porque es el unico que explica la espera.
 */

const SETTINGS_TTL_MS = 60_000
let settingsCache = null

async function getSettings (trx = db) {
  if (trx !== db) {
    const row = await trx('network_settings').where({ id: 1 }).first()
    if (!row) throw new Error('Falta la fila 1 de network_settings (¿corrio la migracion?)')
    return row
  }

  if (settingsCache && settingsCache.expiresAt > Date.now()) return settingsCache.row

  const row = await db('network_settings').where({ id: 1 }).first()
  if (!row) throw new Error('Falta la fila 1 de network_settings (¿corrio la migracion?)')
  settingsCache = { row, expiresAt: Date.now() + SETTINGS_TTL_MS }
  return row
}

/** La llama `PUT /network/dedicated-ip` para que el corte rija en el acto. */
function invalidateSettings () {
  settingsCache = null
}

/**
 * Frena la ENTREGA de direcciones nuevas cuando el operador apago la oferta.
 *
 * No mira las VMs que ya tienen una: apagar el interruptor no le saca la IP a
 * nadie. Tampoco lo llama `reassignIp` -- mover una VM que ya tiene publica a
 * otra direccion del pool no es ganar una nueva, y bloquearlo dejaria al
 * operador sin poder reacomodar el pool justo cuando mas lo necesita.
 */
async function assertPuedeOfrecerIpPublica (trx = db) {
  const s = await getSettings(trx)
  if (s.dedicated_ip_enabled) return true
  throw ApiError.badRequestKey('errors.vm.publicIpOfferingDisabled')
}

module.exports = { getSettings, invalidateSettings, assertPuedeOfrecerIpPublica }
