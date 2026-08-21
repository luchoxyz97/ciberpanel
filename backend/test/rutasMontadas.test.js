'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')

const app = require('../src/app')
const db = require('../src/db/knex')

/**
 * Que las rutas esten REALMENTE montadas.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE ESTE ARCHIVO
 * ------------------------------------------------------------------------
 *
 * Durante la poda, un corte que quitaba `/api/vpn` y `/api/vpc` de `app.js` se
 * llevo puestos otros DIECISEIS montajes: auth, users, vms, billing, payments,
 * templates, plans, host y network. La API quedo contestando 404 a casi todo.
 *
 * Y nada lo detecto. Los 368 tests siguieron en verde --- ninguno ejercitaba el
 * montaje ---, `require('./src/app')` siguio funcionando --- el archivo seguia
 * siendo JavaScript valido --- y el servidor arranco sin una sola queja. Se
 * descubrio recien al pedirle un endpoint a la API ya desplegada.
 *
 * Es la forma de falla mas cara que hay: silenciosa y con todos los semaforos en
 * verde. Este archivo la vuelve ruidosa.
 *
 * ------------------------------------------------------------------------
 * SE PRUEBA EL COMPORTAMIENTO, NO LA ESTRUCTURA
 * ------------------------------------------------------------------------
 *
 * La primera version de esto leia la pila de middlewares de Express. Fue un
 * error por dos motivos: Express 5 cambio esa estructura --- ya no hay `regexp`
 * sino `matchers` --- y, sobre todo, la pila no es la pregunta. La pregunta es
 * que contesta la API.
 *
 * Se levanta la app en un puerto efimero y se le pide de verdad. La distincion
 * que importa es **401 contra 404**: 401 dice "existe y pide credenciales" --- o
 * sea, esta montada ---, 404 dice "no hay nada ahi". Es exactamente la diferencia
 * que nadie vio durante la poda.
 */

let server
let base

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app).listen(0, '127.0.0.1', resolve)
  })
  base = `http://127.0.0.1:${server.address().port}`
})

/**
 * Se cierra el servidor Y la pileta de conexiones.
 *
 * Sin lo segundo el proceso de tests no termina nunca: knex deja conexiones
 * abiertas y el corredor de node espera a que el bucle de eventos se vacie. Es
 * el precio de probar la app de verdad en vez de su estructura, y vale la pena.
 */
test.after(async () => {
  await new Promise((r) => server ? server.close(r) : r())
  await db.destroy()
})

async function estado (ruta) {
  const res = await fetch(`${base}${ruta}`)
  return res.status
}

test('las rutas del panel contestan, aunque sea pidiendo credenciales', async () => {
  // La lista es explicita y no se deriva del directorio: si alguien borra un
  // archivo de rutas a proposito, tiene que venir a borrar tambien este renglon
  // --- que es el momento de preguntarse si de verdad quiere.
  const rutas = [
    '/api/auth/me', '/api/users', '/api/templates', '/api/payments',
    '/api/host/resources', '/api/vms', '/api/network/resync', '/api/support/tickets',
    '/api/audit'
  ]
  const perdidas = []
  for (const r of rutas) {
    const s = await estado(r)
    // 404 es el unico que denuncia una ruta sin montar. Cualquier otro codigo
    // --- 401 sin token, 403 sin permiso, 405 por el metodo --- prueba que hay
    // algo del otro lado.
    if (s === 404) perdidas.push(r)
  }
  assert.deepEqual(perdidas, [], `contestan 404 (no montadas): ${perdidas.join(', ')}`)
})

test('las rutas del ciber contestan', async () => {
  // Van aparte porque son las que hacen al producto: si estas no estan, no hay
  // ciber --- el cliente no puede ni pedir una maquina.
  for (const r of ['/api/sesiones/mia', '/api/sesiones/colas', '/api/tiempo/bloques', '/api/tiempo/saldo', '/api/clases']) {
    assert.notEqual(await estado(r), 404, `${r} no esta montada`)
  }
})

test('lo que se podo NO contesta', async () => {
  // La otra mitad: que la poda haya hecho lo que dice. Una ruta de VPN que
  // sobreviviera apuntaria a un modulo borrado y reventaria al primer pedido.
  //
  // Van solo las que tenian PREFIJO PROPIO. `/api/network/bridges` queda afuera
  // aunque tambien se podo: su prefijo lo reclama `/api/network`, que sigue
  // montada y corre su `authenticate` antes de llegar a decidir que no existe.
  // Esperar un 404 ahi seria pedirle a Express algo que no hace, y el test
  // fallaria por una razon que no tiene nada que ver con la poda.
  for (const r of ['/api/vpn/networks', '/api/vpc/networks', '/api/quotes', '/api/ip-pool',
    // La economia de creditos: el ciber cobra tiempo.
    '/api/billing/settings', '/api/promo-codes',
    // Los planes: con dos clases, una tabla aparte para tres numeros no se
    // ganaba el lugar. El tamaño vive en la clase.
    '/api/plans']) {
    assert.equal(await estado(r), 404, `${r} sigue contestando y no deberia`)
  }
})

test('una ruta inventada da 404, o el test anterior no probaria nada', async () => {
  // El control del control: si TODO diera 404 --- por ejemplo porque la app no
  // levanto --- el test de arriba pasaria por el motivo equivocado.
  assert.equal(await estado('/api/esto-no-existe'), 404)
  // Y algo que sabemos que existe y es publico tiene que dar 200: prueba que la
  // app de verdad esta atendiendo.
  assert.equal(await estado('/api/settings/public'), 200)
})
