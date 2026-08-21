'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

/**
 * La cola de correo, y la unica regla que de verdad la gobierna:
 *
 *   **UN CORREO ENTREGADO NO SE REINTENTA NUNCA.**
 *
 * El 2026-08-09 esa regla no existia y salio caro. `olvidarVariables` escribia
 * `null` sobre `mail_queue.variables`, que es `TEXT NOT NULL`, y ese UPDATE era
 * el mismo que marcaba la fila como enviada -- despues del `sendNow`. O sea que
 * en las tres plantillas sensibles (`vm.created.public`, `vm.created.private` y
 * `vm.password.reset`) el marcado fallaba SIEMPRE, la fila volvia a `pending` y
 * el aviso de alta de una VM se entregaba de nuevo cada vez. Al agotar los
 * intentos fallaba tambien el UPDATE del `catch`, la excepcion se escapaba de
 * `drainOnce` y la fila quedaba clavada en `sending`, de donde el rescate la
 * devolvia a `pending` cada diez minutos: sin estado terminal, para siempre.
 *
 * Estos tests corren sin base ni SMTP: se sustituyen `db/knex`, `mailer` y
 * `mailTemplates` en la cache de modulos antes de cargar el servicio. Es la
 * unica forma de ejercitar el camino "el correo salio y despues algo fallo", que
 * es justamente el que nadie prueba a mano.
 */

// --------------------------------------------------------------------------
// Dobles de prueba
// --------------------------------------------------------------------------

/**
 * Un `db` de mentira con la superficie de knex que usa `procesarFila`:
 * `db('tabla').where({...}).update({...})` y `db.fn.now()` / `db.raw()`.
 *
 * Registra cada UPDATE en `updates` y permite programar fallas por numero de
 * llamada, que es como se reproduce "el UPDATE posterior al envio tira".
 */
function fakeDb ({ fallarUpdate = () => false } = {}) {
  const updates = []
  let n = 0

  const qb = () => {
    const estado = {}
    const api = {
      where (cond) { Object.assign(estado, cond); return api },
      async update (cambios) {
        n += 1
        const motivo = fallarUpdate(n, cambios)
        updates.push({ nro: n, where: { ...estado }, cambios, fallo: Boolean(motivo) })
        if (motivo) throw new Error(motivo)
        return 1
      }
    }
    return api
  }

  const db = () => qb()
  db.fn = { now: () => 'NOW()' }
  db.raw = (sql, bindings) => ({ sql, bindings })
  db.__updates = updates
  return db
}

/**
 * Carga `mailQueue` con `db`, `mailer` y `mailTemplates` sustituidos.
 *
 * Se hace pisando `require.cache` antes de cargar el servicio y restaurandolo
 * despues: el modulo se queda con las referencias que capturo al cargarse, asi
 * que restaurar la cache no lo afecta y el proximo `cargarMailQueue` arranca
 * limpio. Sin esto haria falta una base y un SMTP de verdad para probar el unico
 * camino que importa.
 */
function cargarMailQueue ({ db, sendNow, render }) {
  const rutas = {
    knex: require.resolve('../src/db/knex'),
    mailer: require.resolve('../src/services/mailer'),
    plantillas: require.resolve('../src/services/mailTemplates'),
    cola: require.resolve('../src/services/mailQueue')
  }
  const previos = Object.fromEntries(
    Object.entries(rutas).map(([k, ruta]) => [k, require.cache[ruta]])
  )
  const falso = (ruta, exports) => {
    require.cache[ruta] = { id: ruta, filename: ruta, path: ruta, loaded: true, children: [], paths: [], exports }
  }

  falso(rutas.knex, db)
  falso(rutas.mailer, { isConfigured: () => true, sendNow })
  falso(rutas.plantillas, { LOCALES: ['es', 'en'], render })
  delete require.cache[rutas.cola]

  try {
    return require('../src/services/mailQueue')
  } finally {
    for (const [k, ruta] of Object.entries(rutas)) {
      if (previos[k]) require.cache[ruta] = previos[k]
      else delete require.cache[ruta]
    }
    delete require.cache[rutas.cola]
  }
}

const FILA = {
  id: 7,
  to_email: 'alguien@ejemplo.com',
  template_key: 'vm.created.private',
  locale: 'es',
  variables: '{"vm_password":"secreta"}',
  attempts: 0
}

const RENDER_OK = async () => ({ subject: 'Asunto', html: '<p>x</p>', text: 'x' })

// --------------------------------------------------------------------------

test('si el correo se entrego, un fallo posterior NO lo reencola', async () => {
  let enviosReales = 0
  // El segundo UPDATE es el que marca `sent`. El primero es el claim a `sending`.
  const db = fakeDb({ fallarUpdate: (n) => (n === 2 ? "Column 'variables' cannot be null" : false) })
  const mailQueue = cargarMailQueue({
    db,
    render: RENDER_OK,
    sendNow: async () => { enviosReales++ }
  })

  const r = await mailQueue.procesarFila({ ...FILA })

  assert.equal(r, 'enviado', 'la fila tiene que contarse como enviada, no como fallada')
  assert.equal(enviosReales, 1)

  // Ningun UPDATE puede haber devuelto la fila a `pending`: eso es exactamente
  // lo que la haria salir de nuevo en la proxima pasada del worker.
  const reencolada = db.__updates.some((u) => u.cambios.status === 'pending')
  assert.equal(reencolada, false, 'un correo ya entregado volvio a la cola')

  // Y tiene que quedar terminal, o el rescate de colgados la va a reintentar.
  const marcadaEnviada = db.__updates.some((u) => !u.fallo && u.cambios.status === 'sent')
  assert.equal(marcadaEnviada, true, 'la fila quedo sin estado terminal')
})

test('el marcado de enviado no lleva `variables`: el olvido va aparte', async () => {
  // Es la separacion que evita que una mitigacion de seguridad pueda romper la
  // entrega. Si alguien vuelve a meter `variables` en ese UPDATE, este test cae.
  const db = fakeDb()
  const mailQueue = cargarMailQueue({ db, render: RENDER_OK, sendNow: async () => {} })

  await mailQueue.procesarFila({ ...FILA })

  const marcado = db.__updates.find((u) => u.cambios.status === 'sent')
  assert.ok(marcado, 'no se marco la fila como enviada')
  assert.equal('variables' in marcado.cambios, false,
    'el UPDATE que marca `sent` no puede tocar `variables`')
})

test('las variables de una plantilla sensible se olvidan con "{}", nunca con null', async () => {
  // `mail_queue.variables` es TEXT NOT NULL. Un `null` acá no borra el secreto:
  // hace fallar la sentencia, que es como empezo todo.
  const db = fakeDb()
  const mailQueue = cargarMailQueue({ db, render: RENDER_OK, sendNow: async () => {} })

  await mailQueue.procesarFila({ ...FILA })

  const olvido = db.__updates.find((u) => 'variables' in u.cambios)
  assert.ok(olvido, 'no se olvidaron las variables de una plantilla sensible')
  assert.equal(olvido.cambios.variables, '{}')
})

test('una plantilla NO sensible conserva sus variables', async () => {
  const db = fakeDb()
  const mailQueue = cargarMailQueue({ db, render: RENDER_OK, sendNow: async () => {} })

  await mailQueue.procesarFila({ ...FILA, template_key: 'vm.deleted' })

  const olvido = db.__updates.find((u) => 'variables' in u.cambios)
  assert.equal(olvido, undefined, 'se borraron variables que no son un secreto')
})

test('si el envio falla de verdad, la fila SI se reencola', async () => {
  // El contrapeso del primer test: la regla nueva no puede haber matado el
  // reintento legitimo, que es para lo que la cola existe.
  const db = fakeDb()
  const mailQueue = cargarMailQueue({
    db,
    render: RENDER_OK,
    sendNow: async () => { throw new Error('conexion rechazada por el SMTP') }
  })

  const r = await mailQueue.procesarFila({ ...FILA })

  assert.equal(r, 'fallado')
  const reencolada = db.__updates.find((u) => u.cambios.status === 'pending')
  assert.ok(reencolada, 'un fallo real de SMTP tiene que reintentarse')
  assert.equal(reencolada.cambios.attempts, 1)
})

test('al agotar los intentos queda en `failed` y recien ahi olvida las variables', async () => {
  const db = fakeDb()
  const mailQueue = cargarMailQueue({
    db,
    render: RENDER_OK,
    sendNow: async () => { throw new Error('el SMTP no la acepta nunca') }
  })

  // `queueMaxAttempts` es 5 por defecto; con 4 previos, este es el ultimo.
  const r = await mailQueue.procesarFila({ ...FILA, attempts: 4 })

  assert.equal(r, 'fallado')
  const terminal = db.__updates.find((u) => u.cambios.status === 'failed')
  assert.ok(terminal, 'la fila tiene que terminar en `failed`')
  assert.equal('variables' in terminal.cambios, false,
    'el UPDATE terminal tampoco puede tocar `variables`')
  const olvido = db.__updates.find((u) => 'variables' in u.cambios)
  assert.equal(olvido?.cambios.variables, '{}')
})

test('si otro worker ya se llevo la fila, no se manda nada', async () => {
  // El claim atomico `WHERE id=? AND status='pending'` es lo unico que impide
  // que dos workers entreguen el mismo mensaje.
  let envios = 0
  const db = fakeDb()
  // `update` devuelve 1 por defecto; acá hace falta un 0 en el claim.
  const original = db
  const conClaimPerdido = () => ({
    where: () => ({ update: async () => 0 })
  })
  conClaimPerdido.fn = original.fn
  conClaimPerdido.raw = original.raw

  const mailQueue = cargarMailQueue({
    db: conClaimPerdido,
    render: RENDER_OK,
    sendNow: async () => { envios++ }
  })

  const r = await mailQueue.procesarFila({ ...FILA })

  assert.equal(r, null)
  assert.equal(envios, 0, 'se mando un correo de una fila que ya se habia llevado otro worker')
})
