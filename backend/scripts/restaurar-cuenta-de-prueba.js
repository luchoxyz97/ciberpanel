#!/usr/bin/env node
'use strict'

/**
 * Vuelve a marcar como CUENTA DE PRUEBA a un usuario al que se saco del trial
 * sin querer, y a sus VMs como nacidas en la prueba.
 *
 * ------------------------------------------------------------------------
 * QUE PASO
 * ------------------------------------------------------------------------
 *
 * Un administrador quiso darle una IP publica dedicada a la VM de un cliente y
 * el panel no lo dejo, porque el dueño era una cuenta de prueba. El mensaje que
 * vio decia que las IP publicas "se habilitan con la primera recarga de
 * creditos", asi que le acredito saldo -- con la casilla «sacar del trial»
 * tildada, que es el default cuando el panel no tiene pasarela--. Ahi si pudo
 * darle la IP.
 *
 * El problema es lo que hace `trialAccounts.salirDeTrial` ademas de apagar el
 * flag: le borra `created_by_trial` a TODAS las VMs del usuario. O sea que para
 * entregar una direccion se termino ascendiendo al cliente a "cuenta que pago",
 * sin borrado automatico y con el catalogo entero de planes.
 *
 * El panel ya no obliga a eso: un superadministrador puede otorgar la IP como
 * excepcion explicita y auditada (`override_trial_ip`), sin tocar el estado de
 * la cuenta. Este script es para deshacer el ascenso accidental que quedo de
 * antes.
 *
 * ------------------------------------------------------------------------
 * POR QUE UN SCRIPT Y NO UNA FUNCION EN trialAccounts
 * ------------------------------------------------------------------------
 *
 * La contracara simetrica de `salirDeTrial` -- una `volverATrial`-- es
 * tentadora y es justamente lo que no conviene tener a mano: hoy tendria UN
 * llamador, y el riesgo es que mañana alguien la enganche al interruptor
 * «Cuenta de prueba» del panel. Ese interruptor pasaria entonces a ARMAR la
 * cuenta regresiva de borrado de todas las VMs de la persona, que es lo
 * contrario de lo que dice hacer. El dia que haga falta de verdad, se extrae.
 *
 * ------------------------------------------------------------------------
 * LO QUE NO TOCA
 * ------------------------------------------------------------------------
 *
 * `trial_delete_after` (si la VM no esta suspendida, ponerle fecha seria
 * inventar una sentencia), `ip_pool` (la direccion ya otorgada se queda donde
 * esta), `admin_suspended`, `hourly_rate`, `credits` y `billed_until`.
 *
 * Uso:
 *   node scripts/restaurar-cuenta-de-prueba.js --user 57 --vms 13 --actor 1 --motivo "..."
 *   node scripts/restaurar-cuenta-de-prueba.js --user 57 --vms 13 --actor 1 --motivo "..." --apply
 */

const db = require('../src/db/knex')
const audit = require('../src/middleware/audit')

const APLICAR = process.argv.includes('--apply')

function arg (nombre) {
  const i = process.argv.indexOf(`--${nombre}`)
  return i === -1 ? null : process.argv[i + 1]
}

function abortar (mensaje) {
  throw new Error(mensaje)
}

async function main () {
  const userId = Number(arg('user'))
  const vmIds = (arg('vms') || '').split(',').filter(Boolean).map(Number)
  const actorId = Number(arg('actor'))
  const motivo = arg('motivo')

  if (!userId || !vmIds.length || !actorId) {
    abortar('Uso: --user <id> --vms <id[,id...]> --actor <id-del-superadmin> [--motivo "..."] [--apply]')
  }

  // --- Guardas. Ninguna escribe: o pasan todas o no se toca nada -----------

  const usuario = await db('users')
    .leftJoin('roles', 'roles.id', 'users.role_id')
    .where('users.id', userId)
    .select('users.id', 'users.email', 'users.is_trial', 'users.credits', 'roles.slug as role_slug')
    .first()
  if (!usuario) abortar(`No existe el usuario ${userId}`)
  // Espejo de `trialAccounts.aplicaAlRol`: un administrador en trial es una
  // contradiccion, y el panel lo apaga solo en el proximo guardado.
  if (usuario.role_slug !== 'user') abortar(`El usuario ${userId} tiene rol "${usuario.role_slug}": una cuenta de prueba solo tiene sentido en el rol user`)

  const vms = await db('vms').whereIn('id', vmIds).select('id', 'name', 'owner_user_id', 'created_by_trial', 'trial_delete_after', 'admin_suspended', 'hourly_rate', 'billing_exempt', 'ip_pool_id')
  for (const id of vmIds) {
    const vm = vms.find((v) => v.id === id)
    if (!vm) abortar(`No existe la VM ${id}`)
    if (vm.owner_user_id !== userId) abortar(`La VM ${id} (${vm.name}) es del usuario ${vm.owner_user_id}, no del ${userId}`)
    // Re-marcar una VM ya suspendida con fecha puesta la pone a tiro del barrido
    // de inmediato. Eso no lo decide un script.
    if (vm.trial_delete_after) abortar(`La VM ${id} (${vm.name}) ya tiene fecha de borrado (${vm.trial_delete_after}): decidilo a mano`)
    if (vm.admin_suspended) abortar(`La VM ${id} (${vm.name}) esta suspendida: re-marcarla la deja a tiro del barrido`)
  }

  // --- Que va a pasar -----------------------------------------------------

  const ajustes = await db('app_settings').select('trial_delete_after_hours').first()
  const cobrables = await db('vms').where({ owner_user_id: userId, billing_exempt: false }).sum({ tarifa: 'hourly_rate' }).first()
  const tarifa = Number(cobrables.tarifa || 0)
  const saldo = Number(usuario.credits)

  console.log(`Usuario ${usuario.id} <${usuario.email}>  rol=${usuario.role_slug}  is_trial=${usuario.is_trial} -> 1`)
  for (const vm of vms) {
    console.log(`  VM ${vm.id} ${vm.name}: created_by_trial=${vm.created_by_trial} -> 1  (trial_delete_after queda NULL, IP intacta)`)
  }

  // La autonomia se imprime SIEMPRE, aunque nadie la haya pedido: volver a
  // marcar la cuenta la devuelve al circuito de suspension por deuda y borrado
  // automatico, y cuanto le queda es el dato que decide si esto es reversible o
  // si en unas horas no hay VM.
  if (tarifa > 0) {
    const horas = saldo / tarifa
    console.log(`\nSaldo ${saldo.toFixed(6)} a ${tarifa.toFixed(6)}/h = ${horas.toFixed(1)} h hasta la suspension por deuda,`)
    console.log(`y ${ajustes.trial_delete_after_hours} h mas hasta el borrado (app_settings.trial_delete_after_hours; 0 = no borrar nunca).`)
  } else {
    console.log('\nSin tarifa cobrable: esta cuenta no se suspende por deuda.')
  }

  if (!APLICAR) {
    console.log('\nSimulacion. Volve a correr con --apply para escribir.')
    return
  }

  // --- Escritura ----------------------------------------------------------

  // Una sola transaccion: un instante con el usuario marcado y sus VMs no --o al
  // reves-- es el mismo estado intermedio que el panel evita en `salirDeTrial`.
  await db.transaction(async (trx) => {
    await trx('users').where({ id: userId }).update({ is_trial: true, updated_at: trx.fn.now() })
    await trx('vms').whereIn('id', vmIds).update({ created_by_trial: true, updated_at: trx.fn.now() })
  })

  // Actor real y no `null`: quien autoriza esto es una persona, y la bitacora
  // tiene que poder nombrarla. `audit.record` acepta un `req` minimo -- el
  // barrido de `server.js` la llama asi--.
  const req = { user: { id: actorId } }
  await audit.record(req, {
    action: 'user.trial.restore',
    targetType: 'user',
    targetId: userId,
    details: { email: usuario.email, antes: { is_trial: false }, despues: { is_trial: true }, motivo: motivo || null }
  })
  for (const vm of vms) {
    await audit.record(req, {
      action: 'vm.trial.restore',
      targetType: 'vm',
      targetId: vm.id,
      details: {
        name: vm.name,
        owner_user_id: userId,
        antes: { created_by_trial: false },
        despues: { created_by_trial: true },
        trial_delete_after: null,
        ip_pool_id: vm.ip_pool_id || null,
        motivo: motivo || null
      }
    })
  }

  // `audit.record` NO lanza si falla: un fallo de bitacora no tumba una
  // operacion de negocio. Aca la bitacora ES la mitad del objetivo, asi que se
  // relee y se falla ruidosamente.
  const [{ n }] = await db('audit_log')
    .whereIn('action', ['user.trial.restore', 'vm.trial.restore'])
    .where('actor_user_id', actorId)
    .count({ n: 'id' })
  if (Number(n) < 1 + vms.length) {
    abortar(`Los cambios se escribieron pero la bitacora quedo incompleta (${n} fila(s) para ${1 + vms.length} esperadas): registralo a mano`)
  }

  console.log(`\nListo: usuario ${userId} vuelve a ser cuenta de prueba y ${vms.length} VM(s) recuperaron su marca de origen.`)
  console.log('Ojo con el proximo movimiento de creditos: la casilla «sacar del trial» viene tildada por defecto y rehace esto.')
}

main()
  .then(() => db.destroy())
  .catch((err) => {
    console.error('ERROR:', err.message)
    return db.destroy().finally(() => process.exit(1))
  })
