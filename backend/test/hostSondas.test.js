'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const hostInventory = require('../src/services/hostInventory')

/**
 * Las dos sondas que decide el modo laboratorio, probadas por lo que devuelven
 * ante entradas que NO tocan la red.
 *
 * Lo que sale a la red -- resolver un nombre de verdad, preguntar por ARP en la
 * LAN -- no se puede probar en un test sin volverlo dependiente del entorno: en
 * una maquina sin red darian siempre lo mismo y el test pasaria sin probar nada.
 * Lo que si se puede fijar acá es el contrato: que ninguna de las dos tire, que
 * distingan "no hay" de "no pude preguntar", y que los atajos que evitan salir a
 * la red funcionen.
 */

// --- resolveIpv4 -------------------------------------------------------------

test('una IP literal no se consulta al DNS, se devuelve tal cual', async () => {
  // `resolve4('192.168.1.50')` falla con ENOTFOUND y el aviso diria que el
  // nombre no resuelve, sobre algo que no necesita resolverse.
  assert.deepEqual(await hostInventory.resolveIpv4('192.168.1.50'), ['192.168.1.50'])
  assert.deepEqual(await hostInventory.resolveIpv4('10.0.0.1'), ['10.0.0.1'])
})

test('sin nombre no hay consulta ni error', async () => {
  for (const vacio of [null, undefined, '']) {
    assert.deepEqual(await hostInventory.resolveIpv4(vacio), [])
  }
})

test('un nombre que no existe devuelve lista vacia, no una excepcion', async () => {
  // `.invalid` es un TLD reservado justamente para esto (RFC 2606): ningun
  // resolver del mundo lo va a contestar, asi que el test no depende de la red.
  //
  // Que devuelva `[]` y no tire es el contrato: el llamador arma un AVISO, nunca
  // un error, porque un DDNS recien creado todavia no resuelve y rechazarlo
  // obligaria a configurar el panel en un orden que no siempre se puede.
  assert.deepEqual(await hostInventory.resolveIpv4('no-existe-jamas.invalid'), [])
})

// --- arpProbe ----------------------------------------------------------------

test('sin interfaz la sonda ARP queda indeterminada, no "libre"', async () => {
  // La diferencia importa: "libre" autoriza a entregar la direccion, e
  // "indeterminado" solo dice que no se pudo preguntar. Confundirlos haria que
  // un host donde la sonda no funciona entregara direcciones ocupadas creyendo
  // que las verifico.
  const r = await hostInventory.arpProbe('192.168.1.50', '')
  assert.equal(r.indeterminado, true)
  assert.equal(r.ocupada, false)
})

test('lo que no es una IPv4 no se sondea', async () => {
  for (const malo of ['casa.duckdns.org', '999.1.1.1', '', null]) {
    const r = await hostInventory.arpProbe(malo, 'eth0')
    assert.equal(r.indeterminado, true, `no deberia sondear ${malo}`)
    assert.equal(r.ocupada, false)
  }
})

test('sobre una interfaz que no existe no tira: devuelve indeterminado', async () => {
  // Es el caso de un `uplink_interface` mal cargado. Tirar aca convertiria el
  // alta de una IP en un 500 en vez de en un aviso.
  const r = await hostInventory.arpProbe('192.168.1.50', 'no-existe-esta-placa0')
  assert.equal(r.ocupada, false)
  assert.equal(r.indeterminado, true)
})

test('la direccion propia del host no la reporta la sonda', async () => {
  // Nadie hace ARP por si mismo, asi que una direccion que el host YA TIENE sale
  // "libre" de aca. Es correcto y es justamente por lo que `routes/ipPool` cruza
  // ademas contra `ipv4Interfaces()` antes de aceptarla: sin ese segundo
  // chequeo, el panel entregaria su propia direccion a una VM.
  const interfaces = await hostInventory.ipv4Interfaces()
  const propia = interfaces.flatMap((i) => i.addresses.map((a) => a.address))[0]
  if (!propia) return // host sin IPv4: no hay nada que comprobar

  const r = await hostInventory.arpProbe(propia, interfaces[0].name)
  assert.equal(r.ocupada, false, 'la propia no puede reportarse como ocupada')
})
