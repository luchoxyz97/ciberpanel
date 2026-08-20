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

/**
 * La variante para `assertPuedeCrearVm`, que toca TRES tablas en una pasada:
 * `users` (¿es trial?), `app_settings` (¿cuál es el tope?) y `vms` (¿cuántas
 * tiene?). El de arriba devuelve la misma fila para todo, así que no alcanza.
 *
 * Anota además si se pidió `forUpdate`, que es lo único que hace que el tope
 * resista dos altas simultáneas.
 */
function trxPorTabla (filas) {
  const llamadas = []
  const trx = (tabla) => {
    llamadas.push({ op: 'from', tabla })
    const chain = {
      where: () => chain,
      select: () => chain,
      count: () => chain,
      forUpdate: () => { llamadas.push({ op: 'forUpdate', tabla }); return chain },
      first: async () => filas[tabla]
    }
    return chain
  }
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
  assert.deepEqual(
    await trialAccounts.assertPuedeTomarIpPublica(1, trxConUsuario({ is_trial: 0 })),
    { excepcionUsada: false }
  )
})

test('assertPuedeTomarIpPublica no inventa una excepcion sobre una cuenta que ya pago', async () => {
  // El flag mandado de mas no tiene que contar como excepcion: si contara, un
  // superadministrador editando SU PROPIA VM figuraria en la bitacora dandose
  // una excepcion a si mismo, y la pregunta "a quien se le hizo una excepcion"
  // dejaria de tener una respuesta util.
  assert.deepEqual(
    await trialAccounts.assertPuedeTomarIpPublica(1, trxConUsuario({ is_trial: 0 }), { puedeExceptuar: true, pidioExcepcion: true }),
    { excepcionUsada: false }
  )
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

test('assertPuedeTomarIpPublica le habla distinto a quien puede hacer la excepcion', async () => {
  // Mismo estado de la cuenta, dos mensajes: el del cliente manda a recargar
  // creditos, y ese texto leido por un administrador lo manda a resolver una
  // falta de saldo que no existe. Es el incidente que origino la excepcion.
  await assert.rejects(
    () => trialAccounts.assertPuedeTomarIpPublica(57, trxConUsuario({ is_trial: 1 }), { puedeExceptuar: true }),
    (err) => {
      assert.equal(err.status, 400)
      assert.equal(err.messageKey, 'errors.vm.trialNoPublicIpAdmin')
      // El id viaja como parametro para que el mensaje pueda nombrar al dueño.
      assert.deepEqual(err.params, { userId: 57 })
      return true
    }
  )
})

test('assertPuedeTomarIpPublica deja pasar la excepcion pedida por quien puede', async () => {
  assert.deepEqual(
    await trialAccounts.assertPuedeTomarIpPublica(57, trxConUsuario({ is_trial: 1 }), { puedeExceptuar: true, pidioExcepcion: true }),
    { excepcionUsada: true }
  )
})

test('assertPuedeTomarIpPublica rechaza la excepcion de quien no puede hacerla', async () => {
  // La ruta ya lo rebota antes de llegar hasta aca; esto es el invariante para
  // el proximo llamador, que puede no acordarse de mirar el permiso.
  await assert.rejects(
    () => trialAccounts.assertPuedeTomarIpPublica(57, trxConUsuario({ is_trial: 1 }), { pidioExcepcion: true }),
    (err) => {
      assert.equal(err.status, 403)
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

test('assertPuedeCrearVm no le pone tope a una cuenta que ya pago', async () => {
  // Ni siquiera llega a contar: el tope es del trial, no de todos. La cuenta que
  // pago tiene diez VMs y pasa igual.
  const trx = trxPorTabla({
    users: { is_trial: 0 },
    app_settings: { trial_max_vms: 1 },
    vms: { total: 10 }
  })
  assert.equal(await trialAccounts.assertPuedeCrearVm(1, trx), true)
})

test('assertPuedeCrearVm deja crear la primera y rechaza la segunda', async () => {
  const conVms = (total) => trxPorTabla({
    users: { is_trial: 1 },
    app_settings: { trial_max_vms: 1 },
    vms: { total }
  })

  assert.equal(await trialAccounts.assertPuedeCrearVm(1, conVms(0)), true)

  await assert.rejects(
    () => trialAccounts.assertPuedeCrearVm(1, conVms(1)),
    (err) => {
      // 409 y no 400, igual que la guarda de capacidad: el pedido esta bien
      // formado, lo que falta es lugar.
      assert.equal(err.status, 409)
      assert.equal(err.messageKey, 'errors.vm.trialMaxVms')
      // El numero viaja como parametro: el mensaje tiene que poder decir CUAL es
      // el tope, que es configurable.
      assert.equal(err.params.tope, '1')
      return true
    }
  )
})

test('assertPuedeCrearVm trata el cero como sin tope y no como cero VMs', async () => {
  // La convencion de `max_uses` y de los topes de recarga. Importa que sea asi y
  // no al reves: vaciar el campo del formulario deja 0, y con la otra lectura eso
  // seria un panel donde nadie puede crear nada.
  const trx = trxPorTabla({
    users: { is_trial: 1 },
    app_settings: { trial_max_vms: 0 },
    vms: { total: 7 }
  })
  assert.equal(await trialAccounts.assertPuedeCrearVm(1, trx), true)
})

test('assertPuedeCrearVm bloquea la fila del usuario antes de contar', async () => {
  // Sin el FOR UPDATE, dos altas simultaneas de la misma cuenta cuentan las dos
  // "tiene 0" y las dos pasan un tope de 1. Es la unica parte de esta regla que
  // un test de logica puede verificar y una prueba manual no.
  const trx = trxPorTabla({
    users: { is_trial: 1 },
    app_settings: { trial_max_vms: 1 },
    vms: { total: 0 }
  })
  await trialAccounts.assertPuedeCrearVm(1, trx)

  assert.ok(
    trx.llamadas.some((c) => c.op === 'forUpdate' && c.tabla === 'users'),
    'tiene que tomar el candado sobre la fila del usuario'
  )
})

test('assertPuedeUsarPlan no le mira el plan a una cuenta que ya pago', async () => {
  const trx = trxPorTabla({ users: { is_trial: 0 } })
  assert.equal(await trialAccounts.assertPuedeUsarPlan(1, { name: 'Alto rendimiento', trial_allowed: 0 }, trx), true)
})

test('assertPuedeUsarPlan rechaza a un trial el plan que no lo admite', async () => {
  const trx = trxPorTabla({ users: { is_trial: 1 } })
  await assert.rejects(
    () => trialAccounts.assertPuedeUsarPlan(1, { name: 'Alto rendimiento', trial_allowed: 0 }, trx),
    (err) => {
      assert.equal(err.status, 400)
      assert.equal(err.messageKey, 'errors.vm.trialPlanNotAllowed')
      // El nombre viaja como parametro: el usuario esta mirando una lista de
      // varios planes y tiene que saber cual le reboto.
      assert.equal(err.params.plan, 'Alto rendimiento')
      return true
    }
  )
})

test('assertPuedeUsarPlan no prohibe nada sin dato: una VM a medida o un plan sin la columna', async () => {
  // Los dos casos en que la ausencia se tiene que leer como "permitido". El
  // default de la columna es `true`, asi que un plan leido con un select parcial
  // no puede volverse prohibido por accidente -- y una VM sin plan la arma un
  // administrador, no un trial.
  const trx = trxPorTabla({ users: { is_trial: 1 } })
  assert.equal(await trialAccounts.assertPuedeUsarPlan(1, null, trx), true)
  assert.equal(await trialAccounts.assertPuedeUsarPlan(1, { name: 'Básico' }, trx), true)
  assert.equal(await trialAccounts.assertPuedeUsarPlan(1, { name: 'Básico', trial_allowed: 1 }, trx), true)
})

test('las dos plantillas del borrado automatico existen en los dos idiomas', () => {
  const { PLANTILLAS } = require('../src/config/emailTemplates')

  // La de suspension de un trial no es un duplicado por gusto: `service.suspended`
  // promete literalmente "No se borro nada", y para una VM de prueba eso pasa a
  // ser mentira. Este test es lo que impide que alguien las unifique de nuevo.
  for (const locale of ['es', 'en']) {
    const suspension = PLANTILLAS['service.suspendedTrial'].defaults[locale]
    assert.ok(suspension, `falta service.suspendedTrial en ${locale}`)
    assert.match(suspension.body_html, /\{\{delete_at\}\}/, `${locale}: tiene que decir CUANDO se borra`)
    assert.match(suspension.subject, /\{\{delete_at\}\}/, `${locale}: la fecha tiene que estar en el asunto`)

    const borrado = PLANTILLAS['vm.trialDeleted'].defaults[locale]
    assert.ok(borrado, `falta vm.trialDeleted en ${locale}`)
    assert.match(borrado.body_html, /\{\{vm_name\}\}/, `${locale}: tiene que nombrar la maquina`)
  }

  // Y la vieja tiene que seguir diciendo que no se borro nada: es cierta para
  // todo el que no es trial, que es la mayoria.
  assert.match(PLANTILLAS['service.suspended'].defaults.es.body_html, /No se borró nada/)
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
    // Antes esto exigia la cadena "Mercado Pago". Ya no: la pasarela se puede
    // apagar desde el panel (`topup_mode`), asi que prometerla por nombre vuelve
    // el mensaje falso justo en el panel donde no existe. Lo que tiene que
    // seguir estando es la SALIDA, y esa hoy es la pantalla de recarga, que es
    // la unica que sabe que canales hay.
    assert.match(texto, /Cargar saldo|Add credits/, `${locale}: tiene que decir como se habilita`)
    assert.match(texto, /soporte|support/i, `${locale}: tiene que ofrecer la via manual`)
    assert.match(texto, /VPN/, `${locale}: tiene que aclarar que la VM no queda aislada`)
  }
})

test('el mensaje para el administrador no habla de saldo y ofrece la excepcion', () => {
  const { MESSAGES } = require('../src/i18n/messages')
  for (const locale of ['es', 'en']) {
    const texto = MESSAGES[locale]['errors.vm.trialNoPublicIpAdmin']
    const delCliente = MESSAGES[locale]['errors.vm.trialNoPublicIp']
    assert.ok(texto, `falta la clave en ${locale}`)

    // Los dos rechazos son de la misma regla y tienen que sonar distinto, por el
    // mismo motivo que el de la oferta apagada no dice lo mismo que este: si un
    // administrador lee el texto del cliente, sale a resolver una falta de saldo
    // que no existe. Paso de verdad: la cuenta tenia creditos de un promo y lo
    // que la frenaba era el flag.
    assert.notEqual(texto, delCliente, `${locale}: el admin no puede leer el texto del cliente`)
    assert.doesNotMatch(texto, /recarga|créditos|creditos|Cargar saldo|top-up|credits/i, `${locale}: no puede sugerir que falta plata`)
    assert.match(texto, /excepci[óo]n|exception/i, `${locale}: tiene que nombrar la puerta que si existe`)
    assert.match(texto, /pool/i, `${locale}: tiene que decir que la direccion vuelve al pool`)
    assert.match(texto, /\{userId\}/, `${locale}: tiene que poder nombrar al dueño`)
  }
})

test('solo el superadministrador puede hacer la excepcion de IP publica', () => {
  // Congela la decision, que es de politica y no de codigo: entregarle una de
  // las 17 direcciones a una cuenta que no pago es del dueño del panel. El dia
  // que alguien le agregue el permiso al rol Administrador "para que pueda
  // ayudar", este test lo frena y lo obliga a discutirlo.
  const { ROLES } = require('../src/config/rbac')
  const permisos = (slug) => ROLES.find((r) => r.slug === slug).permissions

  assert.ok(!permisos('admin').includes('network.public_ip.manage'), 'el rol Administrador no puede exceptuar')
  assert.ok(permisos('superadmin').includes('network.public_ip.manage'), 'el Super Administrador si')
})
