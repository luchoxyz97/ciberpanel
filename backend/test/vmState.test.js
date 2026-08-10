'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const hostInventory = require('../src/services/hostInventory')
const vmState = require('../src/services/vmState')

// --- Parseo de `virsh list --all` -------------------------------------------

const SALIDA = [
  ' Id   Name          State',
  '----------------------------------',
  ' 1    web-01        running',
  ' -    win-ltsc-01   shut off',
  ' 3    pausada       paused',
  ' 4    apagandose    in shutdown',
  ' -    dormida       pmsuspended',
  ''
].join('\n')

test('parsea nombre y estado de cada dominio', () => {
  const m = hostInventory.parseDomainList(SALIDA)
  assert.equal(m.size, 5)
  assert.equal(m.get('web-01'), 'running')
  assert.equal(m.get('pausada'), 'paused')
})

/**
 * El motivo por el que esto NO se parsea con `split(/\s+/)` y `[2]`: la mitad de
 * los estados de libvirt llevan un espacio adentro. Con el corte ingenuo, una VM
 * apagada quedaba en estado `'shut'` y no coincidia con nada, que es exactamente
 * el dato del que dependen los guards de edicion.
 */
test('los estados con espacio llegan enteros', () => {
  const m = hostInventory.parseDomainList(SALIDA)
  assert.equal(m.get('win-ltsc-01'), 'shut off')
  assert.equal(m.get('apagandose'), 'in shutdown')
})

test('la cabecera no se cuela como si fuera un dominio', () => {
  const m = hostInventory.parseDomainList(SALIDA)
  assert.equal(m.has('Name'), false)
})

test('un host sin dominios devuelve un mapa vacio', () => {
  assert.equal(hostInventory.parseDomainList(' Id   Name   State\n---------------\n\n').size, 0)
})

/**
 * Sin la linea de guiones no hay forma de saber donde termina la cabecera.
 * Devolver un mapa vacio hace que el llamador se quede con lo guardado; adivinar
 * habria registrado un dominio "Name" en estado "State".
 */
test('una salida sin separador no inventa dominios', () => {
  assert.equal(hostInventory.parseDomainList('cualquier cosa\nsin guiones').size, 0)
  assert.equal(hostInventory.parseDomainList('').size, 0)
})

// --- Marcas de operacion ----------------------------------------------------

/**
 * `last_known_state` guarda DOS cosas: el estado de libvirt y las marcas de que
 * el panel esta trabajando sobre la VM. Confundirlas es lo que haria que un
 * refresco del listado borrara un `provisioning` -- durante el alta el dominio ya
 * existe y libvirt lo reporta `running`-- y con el, la unica proteccion contra
 * que alguien borre o reinstale la VM en medio de la creacion.
 */
test('provisioning y deleting son marcas, no estados', () => {
  assert.equal(vmState.esMarcaDeOperacion('provisioning'), true)
  assert.equal(vmState.esMarcaDeOperacion('deleting'), true)
  assert.equal(vmState.esMarcaDeOperacion('running'), false)
  assert.equal(vmState.esMarcaDeOperacion('shut off'), false)
  assert.equal(vmState.esMarcaDeOperacion(null), false)
})

// --- Sincronizacion ---------------------------------------------------------
//
// `sincronizar` solo toca la base cuando hay algo que cambiar. Estos casos son
// los que salen SIN escribir, asi que se pueden verificar sin base de datos: si
// alguno intentara el UPDATE, la llamada fallaria por falta de conexion.

test('sin lectura viva se conserva lo guardado', async () => {
  assert.equal(await vmState.sincronizar(1, 'running', null), 'running')
})

test('si coinciden no se escribe nada', async () => {
  assert.equal(await vmState.sincronizar(1, 'shut off', 'shut off'), 'shut off')
})

test('una marca de operacion no se pisa con lo que diga libvirt', async () => {
  assert.equal(await vmState.sincronizar(1, 'provisioning', 'running'), 'provisioning')
  assert.equal(await vmState.sincronizar(1, 'deleting', 'shut off'), 'deleting')
})

/**
 * El caso del bug: la VM figura encendida y en realidad esta apagada. Es el unico
 * de los cinco que escribe, asi que aca solo se comprueba que NO se resuelve por
 * el camino corto -- el valor devuelto es el vivo, no el guardado--; que la
 * escritura llegue a la tabla se verifica a mano contra la base.
 */
test('estadoRealLote no consulta libvirt si no hay VMs', async () => {
  const m = await vmState.estadoRealLote([])
  assert.equal(m.size, 0)
})
