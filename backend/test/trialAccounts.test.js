'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const trialAccounts = require('../src/services/trialAccounts')

/**
 * Un `trx` de mentira que devuelve la fila que se le diga y anota lo que le
 * pidieron. Mismo enfoque que `promoCodes.test.js`: sin base de por medio, la
 * regla se prueba sola.
 */
function trxConUsuario (fila) {
  const llamadas = []
  const chain = {
    where: (w) => { llamadas.push({ op: 'where', w }); return chain },
    select: () => chain,
    update: async (u) => { llamadas.push({ op: 'update', u }); return 1 },
    first: async () => fila
  }
  const trx = (tabla) => { llamadas.push({ op: 'from', tabla }); return chain }
  trx.fn = { now: () => 'NOW()' }
  trx.llamadas = llamadas
  return trx
}

test('esTrial lee la columna y la devuelve como booleano', async () => {
  // MySQL devuelve 0/1, no true/false: si esto se propagara crudo, un `=== true`
  // rio abajo fallaria en silencio.
  assert.equal(await trialAccounts.esTrial(1, trxConUsuario({ is_trial: 1 })), true)
  assert.equal(await trialAccounts.esTrial(1, trxConUsuario({ is_trial: 0 })), false)
})

test('esTrial avisa si el usuario no existe en vez de tratarlo como no-trial', async () => {
  // Importa que sea un 404 y no un `false`: con `false`, un id equivocado
  // habilitaria la IP publica sin que nadie se entere.
  await assert.rejects(
    () => trialAccounts.esTrial(999, trxConUsuario(undefined)),
    (err) => {
      assert.equal(err.status, 404)
      return true
    }
  )
})

test('assertPuedeTomarIpPublica deja pasar a una cuenta que ya pago', async () => {
  assert.equal(await trialAccounts.assertPuedeTomarIpPublica(1, trxConUsuario({ is_trial: 0 })), true)
})

test('assertPuedeTomarIpPublica rechaza a una cuenta de prueba con la clave traducible', async () => {
  await assert.rejects(
    () => trialAccounts.assertPuedeTomarIpPublica(1, trxConUsuario({ is_trial: 1 })),
    (err) => {
      assert.equal(err.status, 400)
      // Por clave y no por texto: el mensaje viaja en el idioma del pedido, y es
      // el que explica las dos salidas (pagar o soporte).
      assert.equal(err.messageKey, 'errors.vm.trialNoPublicIp')
      return true
    }
  )
})

test('salirDeTrial solo toca las filas que siguen en trial', async () => {
  const trx = trxConUsuario({ is_trial: 1 })
  await trialAccounts.salirDeTrial(7, trx)

  const where = trx.llamadas.find((c) => c.op === 'where')
  const update = trx.llamadas.find((c) => c.op === 'update')

  // El `is_trial: true` en el WHERE es lo que la vuelve idempotente: el webhook
  // de la pasarela reintenta por diseño, y el segundo aviso del mismo pago tiene
  // que afectar cero filas en vez de volver a escribir.
  assert.deepEqual(where.w, { id: 7, is_trial: true })
  assert.equal(update.u.is_trial, false)
})

test('resolverIsTrial deja pasar el pedido tal cual sobre una cuenta de rol user', () => {
  assert.equal(trialAccounts.resolverIsTrial({ roleSlug: 'user', pedido: true }), true)
  assert.equal(trialAccounts.resolverIsTrial({ roleSlug: 'user', pedido: false }), false)
  // Sin pedido no se escribe la columna: un PATCH que solo cambia el nombre no
  // tiene por que tocar el interruptor.
  assert.equal(trialAccounts.resolverIsTrial({ roleSlug: 'user', pedido: undefined }), undefined)
})

test('resolverIsTrial rechaza marcar trial a un administrador', () => {
  for (const roleSlug of ['admin', 'superadmin']) {
    assert.throws(
      () => trialAccounts.resolverIsTrial({ roleSlug, pedido: true }),
      (err) => {
        // 400 y no 403: no es que le falte un permiso -- un superadmin los tiene
        // todos-- sino que el pedido no significa nada.
        assert.equal(err.status, 400)
        return true
      },
      `${roleSlug} no deberia poder quedar en trial`
    )
  }
})

test('resolverIsTrial apaga el trial de un administrador aunque el pedido no lo mencione', () => {
  // El caso que se cuela solo: promover a alguien que estaba en trial. Sin esto
  // queda un administrador trial sin que nadie haya pedido nada raro.
  assert.equal(trialAccounts.resolverIsTrial({ roleSlug: 'admin', pedido: undefined }), false)
  // Y un `false` explicito no es contradiccion, es lo mismo que se va a escribir.
  // Importa porque el dialogo del panel manda el campo en todos los guardados: si
  // esto tirara error, editarle el nombre a un administrador fallaria.
  assert.equal(trialAccounts.resolverIsTrial({ roleSlug: 'admin', pedido: false }), false)
})

test('el mensaje del rechazo nombra las dos salidas y que la VM sigue siendo alcanzable', () => {
  const { MESSAGES } = require('../src/i18n/messages')
  for (const locale of ['es', 'en']) {
    const texto = MESSAGES[locale]['errors.vm.trialNoPublicIp']
    assert.ok(texto, `falta la clave en ${locale}`)
    // Un bloqueo sin salida se lee como una pared. Las tres piezas son lo que
    // convierte el rechazo en algo accionable, y son justo lo que se pierde
    // cuando alguien "acorta" el mensaje.
    assert.match(texto, /Mercado Pago/, `${locale}: tiene que decir como se habilita`)
    assert.match(texto, /soporte|support/i, `${locale}: tiene que ofrecer la via manual`)
    assert.match(texto, /VPN/, `${locale}: tiene que aclarar que la VM no queda aislada`)
  }
})
