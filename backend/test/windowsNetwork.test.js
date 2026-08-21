'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

/**
 * La red que el panel le escribe a una VM Windows.
 *
 * Lo que se prueba no es PowerShell -- eso corre adentro del huesped-- sino las
 * dos reglas que se pagaron con una VM sin internet (`desarollo-lucho`,
 * 2026-08-18, Windows 10 LTSC):
 *
 *   1. el script PONE antes de SACAR, para que un corte a la mitad no deje la
 *      red peor de como estaba;
 *   2. se verifica la PUERTA DE ENLACE, no solo la IP.
 *
 * Las dos son criterio puro y las dos se rompen sin que nada falle: la VM
 * arranca, contesta, muestra su IP, y no sale a internet.
 */

const guestAgent = require('../src/services/guestAgent')
const windowsNetwork = require('../src/services/windowsNetwork')
const linuxNetwork = require('../src/services/linuxNetwork')
const cloudInit = require('../src/services/cloudInit')

const PARAMS = {
  ipAddress: '172.20.0.3',
  prefixLen: 32,
  gatewayIp: '172.20.0.1',
  mtu: 1400,
  dnsServers: ['1.1.1.1', '1.0.0.1']
}

// --- El script que aplica -----------------------------------------------------

test('pone la IP y las rutas ANTES de borrar nada', () => {
  // El orden inverso es el bug: cloudbase-init reinicia Windows en el primer
  // arranque y mata el script en la ventana entre el borrado y el alta. Del otro
  // lado del reinicio la IP vuelve sola -- es persistente-- y la ruta por defecto
  // no, porque era lo unico que el borrado se habia llevado.
  const s = windowsNetwork.buildConfigScript(PARAMS)

  const ponerIp = s.indexOf('New-NetIPAddress')
  const ponerOnLink = s.indexOf("DestinationPrefix '172.20.0.1/32'")
  const ponerDefault = s.indexOf("DestinationPrefix '0.0.0.0/0' -NextHop '172.20.0.1'")
  const limpiar = s.indexOf('Remove-NetIPAddress')

  assert.ok(ponerIp > -1 && ponerOnLink > -1 && ponerDefault > -1 && limpiar > -1)
  assert.ok(ponerIp < ponerOnLink, 'la IP va antes que su ruta on-link')
  assert.ok(ponerDefault < limpiar, 'la limpieza es lo ultimo')
})

test('la limpieza nunca alcanza a lo que el panel acaba de poner', () => {
  const s = windowsNetwork.buildConfigScript(PARAMS)
  assert.match(s, /Where-Object \{ \$_\.IPAddress -ne '172\.20\.0\.3' \}/)
  assert.match(s, /-and \$_\.NextHop -ne '172\.20\.0\.1'/)
})

test('la on-link va explicita a los dos almacenes; la default no puede', () => {
  // Windows rechaza escribir la default directo en el persistente cuando el
  // next-hop queda fuera de la subred: `Invalid parameter PolicyStore
  // PersistentStore`, error 87. Comprobado en Windows 10 LTSC. La on-link si
  // entra, porque su next-hop es 0.0.0.0 y no hay nada que validar.
  const s = windowsNetwork.buildConfigScript(PARAMS)

  for (const store of ['ActiveStore', 'PersistentStore']) {
    assert.ok(
      s.includes(`DestinationPrefix '172.20.0.1/32' -NextHop '0.0.0.0' -PolicyStore ${store}`),
      `falta la on-link en ${store}`
    )
  }
  assert.ok(
    !s.includes("DestinationPrefix '0.0.0.0/0' -NextHop '172.20.0.1' -PolicyStore PersistentStore"),
    'escribir la default en el persistente falla con error 87'
  )
})

test('la default se rehace cuando falta en el almacen persistente', () => {
  // La unica llamada que deja la default en LOS DOS almacenes es la que no lleva
  // `-PolicyStore`, y esa se niega si la ruta ya esta en el activo ("Instance
  // MSFT_NetRoute already exists") sin escribir la persistente. Sin la rama que
  // saca la activa primero, una VM a la que ya le pusieron la ruta a mano vuelve
  // a quedarse sin puerta de enlace en el proximo reinicio.
  const s = windowsNetwork.buildConfigScript(PARAMS)

  assert.match(s, /if \(-not \$persistente\) \{/)
  assert.match(s, /if \(\$activa\) \{/)
  assert.ok(
    s.includes("New-NetRoute -InterfaceIndex $idx -DestinationPrefix '0.0.0.0/0' -NextHop '172.20.0.1' -Confirm:$false"),
    'la default se pone con la llamada que escribe los dos almacenes'
  )
  // Y el caso simetrico: si la persistente esta y la activa no, alcanza con
  // reponer la activa -- volver a escribir la persistente daria "already exists".
  assert.match(s, /\} elseif \(-not \$activa\) \{/)
})

test('sin gateway conocido no se pone NI SE SACA ninguna ruta', () => {
  // Comportamiento que hay que conservar: si el panel no sabe por donde sale la
  // VM, borrarle la ruta que tenga solo puede dejarla peor.
  const s = windowsNetwork.buildConfigScript({ ...PARAMS, gatewayIp: null })
  assert.doesNotMatch(s, /New-NetRoute/)
  assert.doesNotMatch(s, /Remove-NetRoute/)
  assert.match(s, /New-NetIPAddress/)
})

test('el veredicto informa la IP y la puerta de enlace por separado', () => {
  // Un OK/FALLO unico no puede nombrar "la IP entro pero la ruta no", que es
  // justo el estado que hay que detectar.
  for (const s of [windowsNetwork.buildConfigScript(PARAMS), windowsNetwork.buildProbeScript(PARAMS)]) {
    assert.match(s, /CIBERCP ip=\{0\} gw=\{1\} nh=\{2\}/)
  }
  assert.deepEqual(
    windowsNetwork.leerVeredicto('CIBERCP ip=1 gw=0 nh=-'),
    { ip: true, gateway: false, gatewayObservado: null }
  )
  assert.deepEqual(
    windowsNetwork.leerVeredicto('CIBERCP ip=1 gw=1 nh=172.20.0.1'),
    { ip: true, gateway: true, gatewayObservado: '172.20.0.1' }
  )
  assert.equal(windowsNetwork.leerVeredicto('cualquier cosa'), null)
})

test('el sondeo es de solo lectura', () => {
  const s = windowsNetwork.buildProbeScript(PARAMS)
  assert.doesNotMatch(s, /New-Net|Remove-Net|Set-Net|Set-Dns|netsh/)
})

// --- La verificacion ----------------------------------------------------------

/** Deja `guestAgent` contestando lo que diga el guion, y anota que se ejecuto. */
function conAgente ({ ip = '172.20.0.3', respuestas }) {
  const original = { ...guestAgent }
  const corridos = []
  let i = 0

  guestAgent.waitUntilReady = async () => true
  guestAgent.splitBudget = original.splitBudget
  guestAgent.networkInterfaces = async () => [{ addresses: ip ? [{ family: 'ipv4', address: ip }] : [] }]
  guestAgent.powershell = async (domain, script) => {
    corridos.push(script.includes('New-NetIPAddress') ? 'aplicar' : 'sondear')
    const r = respuestas[Math.min(i++, respuestas.length - 1)]
    return typeof r === 'string' ? { exitcode: 0, out: r, err: '' } : r
  }

  const restaurar = () => Object.assign(guestAgent, original)
  return { corridos, restaurar }
}

test('con la IP puesta pero sin ruta por defecto NO dice que esta todo bien', async () => {
  // El corazon del bug: `hasExpectedIp` miraba solo la direccion, asi que una VM
  // sin puerta de enlace contestaba `ok` para siempre -- y el boton «Reparar red»
  // tambien, sin tocar nada.
  const { corridos, restaurar } = conAgente({
    respuestas: ['CIBERCP ip=1 gw=0 nh=-', 'CIBERCP ip=1 gw=1 nh=172.20.0.1']
  })
  try {
    const r = await windowsNetwork.ensureNetwork('vm', PARAMS, { timeoutMs: 30_000 })
    assert.equal(r.status, 'reparada')
    assert.deepEqual(corridos, ['sondear', 'aplicar'])
  } finally {
    restaurar()
  }
})

test('si ya esta todo puesto no se toca la VM', async () => {
  const { corridos, restaurar } = conAgente({ respuestas: ['CIBERCP ip=1 gw=1 nh=172.20.0.1'] })
  try {
    const r = await windowsNetwork.ensureNetwork('vm', PARAMS, { timeoutMs: 30_000 })
    assert.equal(r.status, 'ok')
    assert.deepEqual(corridos, ['sondear'], 'el script que aplica no tiene por que correr')
  } finally {
    restaurar()
  }
})

test('si el script deja la IP y no la ruta, el fallo lo dice con esas palabras', async () => {
  const { restaurar } = conAgente({ respuestas: ['CIBERCP ip=1 gw=0 nh=-', 'CIBERCP ip=1 gw=0 nh=-'] })
  try {
    const r = await windowsNetwork.ensureNetwork('vm', PARAMS, { timeoutMs: 30_000 })
    assert.equal(r.status, 'fallo')
    assert.match(r.detail, /ruta por defecto hacia 172\.20\.0\.1/)
  } finally {
    restaurar()
  }
})

test('una pasada buena no cierra el caso: se confirma del otro lado del reinicio', async () => {
  // Reproduce lo que paso en `desarollo-lucho`: la primera verificacion dio bien,
  // y nueve segundos despues cloudbase-init reinicio la VM y del otro lado
  // faltaba la ruta por defecto. Con una sola confirmacion el panel se iba
  // diciendo "red en orden" sobre una VM sin internet.
  const { corridos, restaurar } = conAgente({
    respuestas: [
      'CIBERCP ip=1 gw=1 nh=172.20.0.1', // sondeo: todo bien
      'CIBERCP ip=1 gw=0 nh=-', //          sondeo tras el reinicio: falta la ruta
      'CIBERCP ip=1 gw=1 nh=172.20.0.1', // se aplica
      'CIBERCP ip=1 gw=1 nh=172.20.0.1' //  y ahora si, confirmada
    ]
  })
  try {
    const r = await windowsNetwork.reintentar('vm', PARAMS, {
      totalMs: 5_000, esperaDeConfirmacion: 10, esperaEntreIntentos: 10
    })
    assert.equal(r.status, 'ok')
    assert.deepEqual(corridos, ['sondear', 'sondear', 'aplicar', 'sondear'])
  } finally {
    restaurar()
  }
})

// --- El user-data, que hace lo mismo en el primer arranque --------------------

test('el user-data de Windows sigue las mismas dos reglas', () => {
  // Son dos scripts distintos que hacen el mismo procedimiento, y el que se
  // olvide de una de las dos reglas vuelve a traer el bug entero.
  const ud = cloudInit.buildWindowsUserData({
    hostname: 'vm', password: 'Vp876pAXxaMmXJ#7', ...PARAMS
  })

  assert.ok(ud.indexOf('New-NetIPAddress') < ud.indexOf('Remove-NetIPAddress'))

  // El bloque de rutas es EL MISMO, no una copia: es la parte que ya se pago
  // cara, y dos versiones de eso vuelven a divergir en el proximo arreglo.
  const bloque = windowsNetwork.bloqueDeRutas('172.20.0.1', 32)
  assert.ok(ud.includes(bloque.split('\n')[3].trim()), 'el user-data no usa el bloque de rutas compartido')

  // Y reintenta la ruta, no solo la IP.
  assert.match(ud, /la ruta por defecto no quedo aplicada, reintentando/)
})

// --- El gemelo de Linux -------------------------------------------------------

test('en Linux vale lo mismo: poner antes de sacar, y verificar la ruta', () => {
  const s = linuxNetwork.buildConfigScript(PARAMS)

  assert.ok(s.indexOf('ip addr replace') < s.indexOf('ip addr del'))
  assert.ok(s.indexOf('ip route replace default') < s.indexOf('ip route del'))
  assert.match(s, /CIBERCP ip=\$IPOK gw=\$GWOK/)
  assert.doesNotMatch(s, /ip addr flush/)
  assert.doesNotMatch(s, /ip route flush/)

  const sinGateway = linuxNetwork.buildConfigScript({ ...PARAMS, gatewayIp: null })
  assert.doesNotMatch(sinGateway, /ip route del/)
})
