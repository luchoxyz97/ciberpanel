'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const networkSettings = require('../src/services/networkSettings')
const { MESSAGES } = require('../src/i18n/messages')

/**
 * Un `trx` de mentira que devuelve la fila de `network_settings` que se le diga.
 * Mismo enfoque que `trialAccounts.test.js`: sin base de por medio.
 *
 * Tiene que ser distinto del `db` real para que `getSettings` tome la rama sin
 * cache -- si no, un test le dejaria el valor cacheado al siguiente y el orden
 * de ejecucion pasaria a importar.
 */
function trxConAjustes (fila) {
  const chain = {
    where: () => chain,
    first: async () => fila
  }
  const trx = () => chain
  trx.fn = { now: () => 'NOW()' }
  return trx
}

test('assertPuedeOfrecerIpPublica deja pasar con la oferta encendida', async () => {
  // MySQL devuelve 1, no `true`.
  const trx = trxConAjustes({ id: 1, dedicated_ip_enabled: 1 })
  assert.equal(await networkSettings.assertPuedeOfrecerIpPublica(trx), true)
})

test('assertPuedeOfrecerIpPublica rechaza con la oferta apagada', async () => {
  const trx = trxConAjustes({ id: 1, dedicated_ip_enabled: 0 })
  await assert.rejects(
    () => networkSettings.assertPuedeOfrecerIpPublica(trx),
    (err) => {
      assert.equal(err.status, 400)
      // La clave importa tanto como el rechazo: es lo que hace que el usuario
      // lea el motivo en su idioma en vez de un texto en español hardcodeado.
      assert.equal(err.messageKey, 'errors.vm.publicIpOfferingDisabled')
      return true
    }
  )
})

test('getSettings revienta si falta la fila 1 en vez de devolver undefined', async () => {
  // Si esto devolviera `undefined`, `s.dedicated_ip_enabled` seria `undefined`
  // -- falsy-- y el panel dejaria de ofrecer IPs por una migracion a medio
  // correr, sin que nadie lo haya decidido.
  const trx = trxConAjustes(undefined)
  await assert.rejects(() => networkSettings.getSettings(trx), /network_settings/)
})

test('el motivo de la oferta apagada esta traducido en los dos idiomas', async () => {
  for (const locale of ['es', 'en']) {
    const texto = MESSAGES[locale]['errors.vm.publicIpOfferingDisabled']
    assert.equal(typeof texto, 'string', `falta la clave en ${locale}`)
    assert.ok(texto.length > 0)
  }
  // No puede decir lo mismo que el rechazo por trial: son dos situaciones
  // distintas y mandan al usuario a hacer cosas distintas.
  assert.notEqual(
    MESSAGES.es['errors.vm.publicIpOfferingDisabled'],
    MESSAGES.es['errors.vm.trialNoPublicIp']
  )
})
