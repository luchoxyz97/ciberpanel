'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

/**
 * La fase que informa la barra de progreso del alta.
 *
 * Se prueba con dobles de `libvirtDomain` y `guestAgent` porque lo que importa
 * no es hablar con libvirt, sino QUE IP se le pregunta al huesped y como se
 * traduce el estado del sistema a una fase. Los dos son puro criterio, y los dos
 * ya estuvieron mal.
 */

const libvirtDomain = require('../src/services/libvirtDomain')
const guestAgent = require('../src/services/guestAgent')
const provisioningStatus = require('../src/services/provisioningStatus')

/** Deja el sistema en un estado dado y devuelve las IPs que se le preguntaron. */
function conHuesped ({ estado = 'running', agente = true, ipsDelHuesped = [] }) {
  const preguntadas = []

  libvirtDomain.domainState = async () => estado
  guestAgent.isResponsive = async () => agente
  guestAgent.networkInterfaces = async () => {
    return [{ addresses: ipsDelHuesped.map((address) => ({ family: 'ipv4', address })) }]
  }

  // `guestHasIp` es lo unico que consulta la IP esperada; envolverlo deja ver
  // con que valor se lo llamo sin tener que exponerlo desde el modulo.
  const original = provisioningStatus.guestHasIp
  const espia = async (domain, ip) => { preguntadas.push(ip); return original(domain, ip) }

  return { preguntadas, espia }
}

test('le pregunta al huesped por la IP PRIVADA, no por la publica', async () => {
  // La regla fundamental del modelo de red: adentro del huesped va siempre la
  // privada. La publica vive en el host y es solo un DNAT, asi que preguntarle a
  // la VM por ella da que no la tiene -- para siempre.
  //
  // Estaba al reves (`ip_address || private_ip`, y `ip_address` es la publica):
  // toda VM creada con IP publica se quedaba clavada en "configurando" al 95%, el
  // dialogo no se cerraba solo y el panel avisaba que tardaba de mas sobre una VM
  // que ya estaba lista.
  const { espia } = conHuesped({ ipsDelHuesped: ['172.20.0.5'] })
  const original = provisioningStatus.guestHasIp
  provisioningStatus.guestHasIp = espia

  try {
    const vm = { name: 'conpublica', private_ip: '172.20.0.5', ip_address: '38.180.186.13' }
    const r = await provisioningStatus.status(vm)
    assert.equal(r.phase, 'lista')
    assert.equal(r.percent, 100)
    assert.equal(r.ready, true)
  } finally {
    provisioningStatus.guestHasIp = original
  }
})

test('una VM sin publica sigue funcionando igual', async () => {
  conHuesped({ ipsDelHuesped: ['172.20.0.9'] })
  const vm = { name: 'nat', private_ip: '172.20.0.9', ip_address: null }
  assert.equal((await provisioningStatus.status(vm)).phase, 'lista')
})

test('si la IP todavia no esta adentro, la fase es configurando', async () => {
  conHuesped({ ipsDelHuesped: ['169.254.3.4'] })
  const vm = { name: 'sinred', private_ip: '172.20.0.9', ip_address: '38.180.186.13' }
  const r = await provisioningStatus.status(vm)
  assert.equal(r.phase, 'configurando')
  assert.equal(r.ready, false)
})

test('sin agente la fase es arrancando, y se informa como tal', async () => {
  conHuesped({ agente: false })
  const r = await provisioningStatus.status({ name: 'x', private_ip: '172.20.0.9' })
  assert.equal(r.phase, 'arrancando')
  assert.equal(r.guest_agent, false)
})

test('con una operacion del panel en curso, un dominio apagado NO es "detenida"', async () => {
  // Durante una reinstalacion el dominio queda apagado unos segundos porque se le
  // esta cambiando el disco por debajo. Informar "detenida" ahi hace retroceder la
  // barra y muestra un cartel de "la VM figura apagada" en una operacion que va
  // bien. Mientras el panel tiene el lock, la fila manda sobre el hipervisor.
  conHuesped({ estado: 'shut off' })
  const enCurso = await provisioningStatus.status({ name: 'x', last_known_state: 'provisioning' })
  assert.equal(enCurso.phase, 'creando')

  const quieta = await provisioningStatus.status({ name: 'x', last_known_state: 'shut off' })
  assert.equal(quieta.phase, 'detenida')
})
