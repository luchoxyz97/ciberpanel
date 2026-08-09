'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const hostCapacity = require('../src/services/hostCapacity')

/**
 * Que protege este test.
 *
 * `evaluar` es la unica pieza del control de capacidad que decide algo, y es
 * pura a proposito: sin ella, la regla viviria adentro de una funcion que habla
 * con `virsh` y con la base, o sea que no se podria probar sin un hipervisor.
 *
 * Lo que se fija aca son cuatro invariantes que, si se rompen, no dan error --
 * dan un host sobrevendido, que es un problema que aparece semanas despues y en
 * forma de VMs que se caen:
 *
 *   1. El disco se mide DOS veces (prometido y real libre) y cualquiera de las
 *      dos alcanza para rechazar.
 *   2. El tope configurado nunca puede prometer mas de lo que el host tiene.
 *   3. Achicar una VM no se rechaza jamas.
 *   4. `enabled: false` deja pasar todo, incluido lo absurdo.
 */

/** Un host parecido al real: 32 hilos, 186 GiB, 3.665 GiB de disco casi vacio. */
function escenario (over = {}) {
  return {
    topes: {
      enabled: true,
      max_vcpus: 48,
      max_memory_mb: 155_648,
      max_disk_gb: 3000,
      min_free_disk_gb: 300,
      ...(over.topes || {})
    },
    comprometido: { vms: 2, vcpus: 12, memory_mb: 16_384, disk_gb: 500, ...(over.comprometido || {}) },
    host: { vcpus: 32, memory_mb: 190_858, disk_free_gb: 3402, disk_total_gb: 3665, ...(over.host || {}) }
  }
}

const PLAN_CHICO = { vcpus: 1, memory_mb: 2048, disk_gb: 20 }

test('un plan chico entra en el host de hoy', () => {
  const r = hostCapacity.evaluar(PLAN_CHICO, escenario())
  assert.equal(r.cabe, true)
  assert.deepEqual(r.motivos, [])
})

test('entra justo: pedir exactamente lo que queda no se rechaza', () => {
  // 48 - 12 = 36 vCPU disponibles.
  const r = hostCapacity.evaluar({ vcpus: 36, memory_mb: 1024, disk_gb: 10 }, escenario())
  assert.equal(r.cabe, true)
})

test('un vCPU mas de lo que queda se rechaza, y el motivo trae los numeros', () => {
  const r = hostCapacity.evaluar({ vcpus: 37, memory_mb: 1024, disk_gb: 10 }, escenario())
  assert.equal(r.cabe, false)
  const m = r.motivos.find((x) => x.recurso === 'vcpus')
  assert.ok(m, 'tiene que nombrar el vCPU')
  assert.equal(m.piden, 37)
  assert.equal(m.disponible, 36)
})

test('la RAM se corta contra el hierro fisico y no contra el tope configurado', () => {
  // Un superadmin distraido pone 900 GB de RAM en la pantalla. El host tiene
  // 186 y no hay swap: sobresuscribir memoria aca mata procesos qemu.
  const e = escenario({ topes: { max_memory_mb: 900_000 } })
  const r = hostCapacity.evaluar({ vcpus: 1, memory_mb: 400_000, disk_gb: 10 }, e)
  assert.equal(r.cabe, false)
  assert.ok(r.motivos.some((m) => m.recurso === 'memory_mb'))
})

test('se informan TODOS los motivos, no solo el primero', () => {
  const r = hostCapacity.evaluar({ vcpus: 999, memory_mb: 999_999, disk_gb: 99_999 }, escenario())
  assert.equal(r.cabe, false)
  const recursos = r.motivos.map((m) => m.recurso).sort()
  assert.deepEqual(recursos, ['disk_free_gb', 'disk_gb', 'memory_mb', 'vcpus'])
})

test('el piso de espacio real rechaza aunque lo prometido entre de sobra', () => {
  // Es la guarda que no se deduce de la suma: los qcow2 son thin, asi que el
  // host puede tener 2.500 GB prometidos de 3.000 -- o sea lugar-- y estar lleno
  // igual porque los huespedes crecieron.
  const e = escenario({
    comprometido: { vcpus: 12, memory_mb: 16_384, disk_gb: 500 },
    host: { disk_free_gb: 310 }
  })
  const r = hostCapacity.evaluar({ vcpus: 1, memory_mb: 2048, disk_gb: 50 }, e)
  assert.equal(r.cabe, false)
  const m = r.motivos.find((x) => x.recurso === 'disk_free_gb')
  assert.ok(m, 'tiene que ser el piso de espacio libre y no el tope de prometido')
  assert.equal(m.disponible, 10) // 310 libres - 300 de piso
  assert.ok(!r.motivos.some((x) => x.recurso === 'disk_gb'), 'lo prometido entraba')
})

test('el tope de prometido rechaza aunque sobre espacio real', () => {
  // El caso simetrico del anterior, y la razon por la que hacen falta las dos
  // guardas: disco vacio pero ya todo vendido.
  const e = escenario({ comprometido: { vcpus: 12, memory_mb: 16_384, disk_gb: 2990 } })
  const r = hostCapacity.evaluar({ vcpus: 1, memory_mb: 2048, disk_gb: 50 }, e)
  assert.equal(r.cabe, false)
  const m = r.motivos.find((x) => x.recurso === 'disk_gb')
  assert.ok(m)
  assert.equal(m.disponible, 10)
})

test('achicar una VM nunca se rechaza, ni con el host al tope', () => {
  const e = escenario({
    comprometido: { vcpus: 48, memory_mb: 155_648, disk_gb: 3000 },
    host: { disk_free_gb: 300 }
  })
  const r = hostCapacity.evaluar({ vcpus: -2, memory_mb: -4096, disk_gb: -100 }, e)
  assert.equal(r.cabe, true, 'un delta negativo se cumple solo, sin caso especial')
})

test('un delta de cero pasa con el host exactamente al tope', () => {
  const e = escenario({
    comprometido: { vcpus: 48, memory_mb: 155_648, disk_gb: 3000 },
    host: { disk_free_gb: 300 }
  })
  assert.equal(hostCapacity.evaluar({ vcpus: 0, memory_mb: 0, disk_gb: 0 }, e).cabe, true)
})

test('con enabled en false no se rechaza nada', () => {
  const e = escenario({ topes: { enabled: false } })
  const r = hostCapacity.evaluar({ vcpus: 9999, memory_mb: 9_999_999, disk_gb: 999_999 }, e)
  assert.equal(r.cabe, true)
  assert.deepEqual(r.motivos, [])
})

test('disponible() nunca devuelve negativos', () => {
  // El asistente usa estos numeros para poner `max` en los campos: un negativo
  // ahi deja el formulario en un estado que no se puede corregir.
  const e = escenario({
    comprometido: { vcpus: 100, memory_mb: 999_999, disk_gb: 99_999 },
    host: { disk_free_gb: 10 }
  })
  const d = hostCapacity.disponible(e)
  assert.equal(d.vcpus, 0)
  assert.equal(d.memory_mb, 0)
  assert.equal(d.disk_gb, 0)
})

test('disponible() coincide con lo que evaluar acepta, al borde', () => {
  // Si estos dos se desincronizan, el asistente ofrece un maximo que el backend
  // rechaza -- y el usuario ve un 409 sobre un formulario que decia que si.
  const e = escenario()
  const d = hostCapacity.disponible(e)
  assert.equal(hostCapacity.evaluar({ vcpus: d.vcpus, memory_mb: 0, disk_gb: 0 }, e).cabe, true)
  assert.equal(hostCapacity.evaluar({ vcpus: d.vcpus + 1, memory_mb: 0, disk_gb: 0 }, e).cabe, false)
  assert.equal(hostCapacity.evaluar({ vcpus: 0, memory_mb: 0, disk_gb: d.disk_gb }, e).cabe, true)
  assert.equal(hostCapacity.evaluar({ vcpus: 0, memory_mb: 0, disk_gb: d.disk_gb + 1 }, e).cabe, false)
})
