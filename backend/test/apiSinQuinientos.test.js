'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')

const app = require('../src/app')
const db = require('../src/db/knex')
const tokens = require('../src/services/tokens')

/**
 * Que ninguna pantalla del panel devuelva 500.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE ESTE ARCHIVO
 * ------------------------------------------------------------------------
 *
 * `rutasMontadas.test.js` prueba que la ruta EXISTA, sin token. Este prueba que
 * ANDE, con uno. Son dos fallas distintas y la segunda fue la que se repitio:
 *
 *  - `userContext` seguia pidiendo `users.credits` despues de que la migracion
 *    la borrara: 500 en TODO pedido autenticado.
 *  - `routes/users.js` seguia pidiendo `users.is_trial`: la grilla de usuarios,
 *    500.
 *  - `routes/payments.js` desestructuraba dos variables de un `Promise.all` de
 *    un elemento: la pantalla de metodos de pago, mal.
 *
 * Las tres son de la misma familia --- codigo que nombra una columna, una tabla
 * o una variable que la poda se llevo --- y las tres pasaron los 380 tests que
 * habia, porque ningun test PEDIA la ruta con un token adentro. Son invisibles
 * hasta que alguien abre la pantalla, que es la peor forma de encontrarlas.
 *
 * ------------------------------------------------------------------------
 * QUE SE AFIRMA, Y QUE NO
 * ------------------------------------------------------------------------
 *
 * Se afirma **solamente que no hay 500**. No que la respuesta sea correcta: eso
 * es lo que prueban los tests de cada modulo. 403 esta bien (el usuario no tiene
 * el permiso), 404 esta bien (el id no existe), 400 esta bien (falta un
 * parametro). Un 500 es siempre un bug del servidor, sin excepcion, y por eso es
 * la unica linea que este archivo defiende.
 *
 * Se piden solo GETs. Ningun POST, ningun DELETE: la base contra la que corre
 * esto es la de verdad, y un test que escribe en produccion es peor que el bug
 * que busca.
 */

let server
let base
let token

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`

  // El superadmin real, no uno inventado: la gracia es recorrer la API con
  // TODOS los permisos puestos, que es cuando cada ruta ejecuta su camino
  // completo en vez de cortar en el 403. Con un usuario pelado, media API
  // contestaria 403 y el test pasaria sin haber mirado nada.
  const admin = await db('users')
    .join('roles', 'roles.id', 'users.role_id')
    .orderBy('roles.level', 'desc')
    .select('users.id', 'users.email', 'roles.slug as role_slug')
    .first()
  assert.ok(admin, 'no hay ningun usuario en la base con el que probar')
  token = tokens.signAccessToken(admin)
})

test.after(async () => {
  await new Promise((r) => server ? server.close(r) : r())
  await db.destroy()
})

/**
 * Un id que exista, para las rutas de detalle.
 *
 * Con `1` a secas, una tabla vacia o con ids salteados daria 404 y la ruta no se
 * ejecutaria: el test pasaria sin haber probado nada. Se busca el primero real y
 * se cae a `1` solo cuando de verdad no hay ninguno.
 */
async function primerId (tabla) {
  const fila = await db(tabla).select('id').orderBy('id').first().catch(() => null)
  return fila ? fila.id : 1
}

test('ninguna ruta GET del panel contesta 500', async () => {
  const [vmId, userId, ticketId, templateId] = await Promise.all([
    primerId('vms'), primerId('users'), primerId('support_tickets'), primerId('os_templates')
  ])

  // TODOS los GET de la API, no una seleccion. La lista se escribe entera a
  // proposito: derivarla del router seria mas corto pero probaria lo que el
  // codigo hace, no lo que tiene que hacer --- y una ruta que se borra sin
  // querer desapareceria de la lista sola, en silencio, que es la falla que este
  // archivo existe para no tener. Al agregar un GET, se agrega aca.
  const rutas = [
    // --- Sesion y cuenta ---
    '/api/auth/me',
    '/api/settings/public',
    '/api/settings',
    '/api/settings/smtp',
    '/api/settings/captcha',
    '/api/settings/email-templates',
    '/api/roles',
    '/api/permissions',
    // --- Administracion ---
    '/api/users',
    '/api/users?q=a&status=active&page=1&limit=10',
    `/api/users/${userId}`,
    '/api/audit',
    '/api/audit?limit=10',
    '/api/templates',
    `/api/templates/${templateId}`,
    '/api/templates/builds',
    // --- Host y maquinas ---
    '/api/host/resources',
    '/api/host/capacity',
    '/api/host/isos',
    '/api/vms',
    '/api/vms?limit=10',
    '/api/vms?managed=true&limit=10',
    `/api/vms/${vmId}`,
    `/api/vms/${vmId}/provisioning`,
    // Las dos que se rompieron de verdad: `/network` es la que leia `gateway`,
    // una variable que la poda dejo suelta, y solo reventaba con filas en la
    // tabla --- con `vms` vacia el test pasaba sin haber entrado nunca a `shape`.
    `/api/vms/${vmId}/network`,
    `/api/vms/${vmId}/usage`,
    // --- El ciber ---
    '/api/clases',
    '/api/sesiones/mia',
    '/api/sesiones/colas',
    '/api/tiempo/bloques',
    '/api/tiempo/bloques/todos',
    '/api/tiempo/saldo',
    // --- Pagos ---
    '/api/payments',
    '/api/payments/methods',
    '/api/payments/settings',
    // --- Soporte ---
    '/api/support/tickets',
    `/api/support/tickets/${ticketId}`
  ]

  const rotas = []
  let doscientos = 0
  for (const r of rutas) {
    const res = await fetch(`${base}${r}`, { headers: { Authorization: `Bearer ${token}` } })
    if (res.ok) doscientos++
    if (res.status >= 500) {
      // El cuerpo va en el mensaje: sin el, el fallo dice "500 en /api/users" y
      // hay que ir al journal a buscar cual era la columna. Con el, el test dice
      // que romper y donde.
      const cuerpo = await res.text().catch(() => '')
      rotas.push(`${r} -> ${res.status} ${cuerpo.slice(0, 300)}`)
    }
  }
  assert.deepEqual(rotas, [], `rutas que revientan:\n  ${rotas.join('\n  ')}`)

  // El control del control, y no es paranoia: si el token no sirviera, TODO
  // daria 401, no habria ningun 500 y este test pasaria sin haber ejecutado una
  // sola linea de las rutas que dice cuidar. Es exactamente la forma de falla
  // que el archivo existe para no tener.
  assert.ok(doscientos > rutas.length * 0.7,
    `solo ${doscientos} de ${rutas.length} rutas contestaron OK: el token no esta autenticando`)
})
