'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const billing = require('../src/services/billing')
const vpnEligibility = require('../src/services/vpnEligibility')

/**
 * Un builder de mentira que anota que filtros le pidieron, para poder afirmar
 * sobre el SQL sin una base de por medio. Mismo enfoque que `trialAccounts.test`.
 *
 * Es THENABLE en vez de tener una operacion terminal, igual que un builder de
 * knex: `select` sigue encadenando -- los subqueries hacen `select(1).from(...)`--
 * y la consulta se resuelve recien cuando alguien la espera. Cada `await`
 * devuelve el siguiente cohorte de la cola, en el orden en que
 * `reconciliarSuspensiones` hace sus tres consultas (bajar, reetiquetar,
 * levantar).
 */
function trxFalso (cohortes) {
  const pendientes = [...cohortes]
  const filtros = []
  const updates = []

  const chain = {
    where: (a, b) => {
      if (typeof a === 'function') a(chain)
      else filtros.push({ op: 'where', a, b })
      return chain
    },
    orWhere: (a, b) => { filtros.push({ op: 'orWhere', a, b }); return chain },
    whereIn: (col, valores) => { filtros.push({ op: 'whereIn', col, valores }); return chain },
    whereNotNull: (col) => { filtros.push({ op: 'whereNotNull', col }); return chain },
    whereRaw: () => chain,
    from: () => chain,
    // Los subqueries de existencia se ejecutan con el mismo `chain`, asi que sus
    // filtros quedan anotados junto a los de afuera. Alcanza para lo que estos
    // tests afirman, que es que el predicado correcto se haya usado.
    whereExists: (fn) => { fn(chain); return chain },
    whereNotExists: (fn) => { fn(chain); return chain },
    select: () => chain,
    update: async (u) => { updates.push(u); return 1 },
    then: (resolve, reject) => Promise.resolve(pendientes.shift() || []).then(resolve, reject)
  }

  const trx = () => chain
  trx.fn = { now: () => 'NOW()' }
  trx.filtros = filtros
  trx.updates = updates
  return trx
}

test('el predicado "recuperable" cuenta a las VMs suspendidas por deuda', () => {
  // ESTE es el test que impide la regresion cara. Quedarse sin saldo suspende
  // TODAS las VMs del usuario, asi que un deudor no tiene ninguna VM ACTIVA por
  // definicion. Si el reetiquetado usara ese predicado, le cambiaria el motivo a
  // la red de todos los deudores -- y con el motivo cambiado, `resumeIfSolvent`
  // deja de levantarlas: el usuario paga y su VPN no vuelve.
  const trx = trxFalso([])
  vpnEligibility.aplicarFiltroVmPrivadaRecuperable(trx())

  const orDeuda = trx.filtros.find(f => f.op === 'orWhere' && f.a === 'vms.suspend_reason')
  assert.ok(orDeuda, 'una VM suspendida por deuda tiene que contar como destino')
  assert.equal(orDeuda.b, billing.SUSPEND_REASON)
})

test('los predicados califican las columnas con `vms.`', () => {
  // Viajan DENTRO de un subquery cuyo outer es `vpn_networks`, que tiene columnas
  // con el mismo nombre. Sin el prefijo, a que tabla se liga cada una la decide
  // una regla de resolucion de MySQL: no falla, contesta otra cosa.
  for (const aplicar of [
    vpnEligibility.aplicarFiltroVmPrivadaActiva,
    vpnEligibility.aplicarFiltroVmPrivadaRecuperable
  ]) {
    const trx = trxFalso([])
    aplicar(trx())
    const columnas = trx.filtros.map(f => f.col || f.a).filter(c => typeof c === 'string')
    assert.ok(columnas.length)
    for (const col of columnas) assert.ok(col.startsWith('vms.'), `sin calificar: ${col}`)
  }
})

test('una red bajada por deuda que se quedo sin maquinas pasa a decir la verdad', async () => {
  const trx = trxFalso([
    [],                                              // nada que bajar
    [{ id: 10, name: 'vpntest', owner_user_id: 52 }], // la huerfana
    []                                               // nada que levantar
  ])

  const r = await vpnEligibility.reconciliarSuspensiones(trx)

  assert.equal(r.reetiquetadas.length, 1)
  assert.equal(r.suspendidas.length, 0)
  assert.equal(trx.updates.length, 1)
  assert.equal(trx.updates[0].suspend_reason, billing.SUSPEND_REASON_VPN_SIN_VM)
  // `admin_suspended` ya valia 1: volver a escribirlo seria inofensivo, pero
  // `billed_until` NO. Reiniciar el reloj de una red que sigue abajo le regala
  // -- o le cobra-- tiempo que no devengo, y es el error que `liftVpnSuspension`
  // existe para no cometer.
  assert.equal('billed_until' in trx.updates[0], false)
})

test('el reetiquetado filtra por el motivo exacto de la deuda', async () => {
  const trx = trxFalso([[], [{ id: 10, name: 'vpntest', owner_user_id: 52 }], []])
  await vpnEligibility.reconciliarSuspensiones(trx)

  const porMotivo = trx.filtros.find(f =>
    f.op === 'where' && f.a && f.a.suspend_reason === billing.SUSPEND_REASON)
  assert.ok(porMotivo, 'tiene que filtrar por "Sin créditos" y no por "hay algun motivo"')
  assert.equal(porMotivo.a.admin_suspended, 1)

  // Si esto se relajara a `whereNotNull('suspend_reason')`, una red que un
  // administrador bajo a mano -- por abuso, por un tema legal-- quedaria bajo una
  // regla automatica que despues la puede volver a levantar sola.
  const porPresencia = trx.filtros.find(f =>
    f.op === 'whereNotNull' && f.col === 'suspend_reason')
  assert.equal(porPresencia, undefined)
})

test('sin nada que reconciliar no escribe una sola fila', async () => {
  const trx = trxFalso([[], [], []])
  const r = await vpnEligibility.reconciliarSuspensiones(trx)

  // Corre cada minuto: un reconciliador que escribe igual moveria `updated_at`
  // de todas las redes del panel 1440 veces por dia.
  assert.equal(trx.updates.length, 0)
  assert.deepEqual(r, { suspendidas: [], reetiquetadas: [], reanudadas: [] })
})
