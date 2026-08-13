'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const osDetect = require('../src/services/osDetect')
const guestAgent = require('../src/services/guestAgent')
const osInspect = require('../src/services/osInspect')
const networkEngine = require('../src/services/networkEngine')

/**
 * Se sobreescriben los exports de los modulos reales, que es como prueba el
 * resto del repo (ver `provisioningStatus.test.js` y `serialConsole.test.js`):
 * no hay libreria de mocking y no se agrega una para esto.
 */
function conCanales ({ agente = null, disco = null, publicar }, fn) {
  const osInfoOriginal = guestAgent.osInfo
  const inspectOriginal = osInspect.inspect
  const publicarOriginal = networkEngine.provisionDefaultPorts

  guestAgent.osInfo = async () => agente
  osInspect.inspect = async () => disco

  // `provisionDefaultPorts` se sustituye SIEMPRE, aunque el test no lo mire.
  // `detectAndPersist` lo llama en cada transicion desde 'unknown', y el de
  // verdad consulta la base y termina en `syncAllRules()`: un test no puede
  // tocar el nftables del host.
  const llamadas = []
  networkEngine.provisionDefaultPorts = async (id, opts) => {
    llamadas.push({ id, opts })
    if (publicar) return publicar(id, opts)
    return null
  }

  return Promise.resolve(fn(llamadas)).finally(() => {
    guestAgent.osInfo = osInfoOriginal
    osInspect.inspect = inspectOriginal
    networkEngine.provisionDefaultPorts = publicarOriginal
  })
}

/** `trx` de mentira: anota el patch en vez de escribirlo. */
function trxQueAnota (anotador) {
  const chain = {
    where: () => chain,
    update: async (patch) => { anotador.patch = patch; return 1 }
  }
  const trx = () => chain
  trx.fn = { now: () => 'NOW()' }
  return trx
}

const VM = { id: 7, name: 'prueba', os_family: 'unknown' }

// --- Orden de los tres canales ---------------------------------------------

test('con agente, gana el agente', async () => {
  await conCanales(
    { agente: { family: 'windows', name: 'Windows Server 2022' }, disco: { family: 'linux', name: 'Debian 13' } },
    async () => {
      const r = await osDetect.detect(VM)
      // El agente dice lo que esta CORRIENDO; el disco, lo que esta instalado.
      // Cuando los dos hablan, manda el que vio arrancar la maquina.
      assert.equal(r.source, 'guest-agent')
      assert.equal(r.family, 'windows')
      assert.equal(r.remotePort, osDetect.RDP_PORT)
    }
  )
})

test('sin agente, gana el disco', async () => {
  await conCanales(
    { agente: null, disco: { family: 'linux', name: 'Debian 13', variant: 'debian', windowsBranch: null } },
    async () => {
      const r = await osDetect.detect(VM, 'windows') // hay plantilla, y NO tiene que ganar
      assert.equal(r.source, 'disk')
      assert.equal(r.family, 'linux')
      assert.equal(r.variant, 'debian')
      assert.equal(r.remotePort, osDetect.SSH_PORT)
    }
  )
})

test('sin agente ni disco, queda la plantilla', async () => {
  await conCanales({ agente: null, disco: null }, async () => {
    const r = await osDetect.detect(VM, 'windows')
    assert.equal(r.source, 'template')
    assert.equal(r.family, 'windows')
  })
})

test('sin nada, unknown y sin puerto', async () => {
  // El caso de la VM vacia recien creada: no es un error, es la respuesta.
  await conCanales({ agente: null, disco: null }, async () => {
    const r = await osDetect.detect(VM, null)
    assert.equal(r.source, 'none')
    assert.equal(r.family, 'unknown')
    assert.equal(r.remotePort, null)
  })
})

test('el disco trae la rama de Windows', async () => {
  await conCanales(
    { disco: { family: 'windows', name: 'Windows Server 2022 Standard', variant: null, windowsBranch: 'server' } },
    async () => {
      const r = await osDetect.detect(VM)
      assert.equal(r.windowsBranch, 'server')
    }
  )
})

// --- Persistencia y sus consecuencias ---------------------------------------

test('unknown no escribe nada', async () => {
  await conCanales({ agente: null, disco: null }, async () => {
    const anotador = {}
    const r = await osDetect.detectAndPersist(VM, null, trxQueAnota(anotador))
    assert.equal(r.family, 'unknown')
    // Pisar `os_family` con 'unknown' borraria una deteccion buena anterior.
    assert.equal(anotador.patch, undefined)
  })
})

test('se guarda la fuente, la variante y la rama', async () => {
  await conCanales(
    { disco: { family: 'windows', name: 'Win Server 2022', variant: null, windowsBranch: 'server' } },
    async () => {
      const anotador = {}
      await osDetect.detectAndPersist(VM, null, trxQueAnota(anotador))
      assert.equal(anotador.patch.os_family, 'windows')
      assert.equal(anotador.patch.os_detected_source, 'disk')
      assert.equal(anotador.patch.windows_branch, 'server')
      assert.equal(anotador.patch.remote_port, osDetect.RDP_PORT)
    }
  )
})

test('el agente no borra la variante que ya habia leido el disco', async () => {
  // El agente no reporta ni variante ni rama. Si el patch las incluyera en
  // `null`, una redeteccion con la VM encendida perderia lo que se sabia.
  await conCanales({ agente: { family: 'linux', name: 'Debian GNU/Linux 13' } }, async () => {
    const anotador = {}
    await osDetect.detectAndPersist(VM, null, trxQueAnota(anotador))
    assert.ok(!('os_variant' in anotador.patch))
    assert.ok(!('windows_branch' in anotador.patch))
  })
})

test('al pasar de unknown a un SO real se publica el puerto de acceso', async () => {
  await conCanales({
    disco: { family: 'windows', name: 'Win', variant: null, windowsBranch: null },
    publicar: async () => ({ public_port: 31234 })
  }, async (llamadas) => {
    const r = await osDetect.detectAndPersist({ ...VM, os_family: 'unknown' }, null, trxQueAnota({}))
    // Es la brecha que esto vino a cerrar: antes se detectaba y el 3389
    // quedaba sin publicar para siempre.
    assert.deepEqual(llamadas, [{ id: 7, opts: { os: 'windows' } }])
    assert.deepEqual(r.accessPort, { public_port: 31234 })
  })
})

test('una redeteccion sobre una VM que YA tenia SO no vuelve a publicar', async () => {
  await conCanales({ agente: { family: 'linux', name: 'Debian 13' } }, async (llamadas) => {
    // Ya estaba en 'linux': no hay transicion, y cada clic del boton
    // dispararia un `syncAllRules` al pedo.
    await osDetect.detectAndPersist({ ...VM, os_family: 'linux' }, null, trxQueAnota({}))
    assert.deepEqual(llamadas, [])
  })
})

test('si falla publicar el puerto, la deteccion igual queda guardada', async () => {
  await conCanales({
    disco: { family: 'linux', name: 'Debian 13', variant: 'debian', windowsBranch: null },
    publicar: async () => { throw new Error('no hay puertos libres') }
  }, async () => {
    const anotador = {}
    const r = await osDetect.detectAndPersist(VM, null, trxQueAnota(anotador))
    assert.equal(r.family, 'linux')
    assert.equal(anotador.patch.os_family, 'linux')
    assert.match(r.accessPortError, /no hay puertos libres/)
  })
})
