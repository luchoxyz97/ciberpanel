'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const w = require('../src/services/windowsUnattend')

const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8')

/**
 * Instalacion desatendida de Windows desde el panel.
 *
 * Los fixtures son salidas REALES de `wimlib-imagex info` sobre los dos ISOs que
 * hay en este host, capturadas el 2026-08-20. Probar contra texto inventado no
 * serviria: lo que este porte tiene que acertar es exactamente el formato que
 * devuelve la herramienta, incluida la parte que no se ve a simple vista -- que
 * la cabecera del WIM trae claves que se pisan con las de las imagenes.
 */

// --------------------------------------------------------------------------
// Lectura de las ediciones
// --------------------------------------------------------------------------

test('un ISO de una sola edicion se lee entero', () => {
  const ims = w.parsearImagenes(fixture('wimlib-win10-ltsc.txt'))
  assert.equal(ims.length, 2)
  assert.equal(ims[0].index, 1)
  assert.equal(ims[0].editionId, 'EnterpriseS')
  assert.equal(ims[0].installationType, 'Client')
  assert.equal(ims[0].build, 19041)
})

test('un ISO de Server con cuatro ediciones las devuelve las cuatro, en orden', () => {
  const ims = w.parsearImagenes(fixture('wimlib-server-2012r2.txt'))
  assert.equal(ims.length, 4)
  assert.deepEqual(ims.map((i) => i.index), [1, 2, 3, 4])
  assert.deepEqual(ims.map((i) => i.editionId),
    ['ServerStandard', 'ServerStandard', 'ServerDatacenter', 'ServerDatacenter'])
})

/**
 * La cabecera «WIM Information» trae `Version`, `Size` y `Part Number`, que se
 * pisarian con campos de una imagen. Cada `Index:` abre una imagen nueva y lo
 * anterior se descarta; sin eso, la primera edicion saldria contaminada.
 */
test('la cabecera del WIM no se cuela adentro de la primera edicion', () => {
  const ims = w.parsearImagenes(fixture('wimlib-win10-ltsc.txt'))
  assert.equal(ims[0].name, 'Windows 10 Enterprise LTSC 2021')
  assert.ok(!('Compression' in ims[0]))
})

// --------------------------------------------------------------------------
// Rama y drivers, deducidos de la edicion
// --------------------------------------------------------------------------

/**
 * La rama sale de `Installation Type` y no de adivinar. En `make-unattend.sh` se
 * deducia del nombre de la carpeta de drivers que tecleaba el operador, y
 * confundirlas ya rompio una plantilla en produccion.
 */
test('la rama sale de Installation Type, y «Server Core» es rama server', () => {
  const [core, gui] = w.parsearImagenes(fixture('wimlib-server-2012r2.txt'))
  assert.equal(core.installationType, 'Server Core')
  assert.equal(w.ramaDe(core), 'server')
  assert.equal(w.ramaDe(gui), 'server')
  assert.equal(w.ramaDe(w.parsearImagenes(fixture('wimlib-win10-ltsc.txt'))[0]), 'client')
})

test('la carpeta de drivers sale de la version, no de un parametro tecleado', () => {
  assert.equal(w.carpetaVirtio(w.parsearImagenes(fixture('wimlib-win10-ltsc.txt'))[0]), 'w10')
  assert.equal(w.carpetaVirtio(w.parsearImagenes(fixture('wimlib-server-2012r2.txt'))[0]), '2k12R2')
})

/**
 * Windows 11 declara `Major Version: 10`, igual que Windows 10. No es un error
 * de lectura: es lo que reporta. Lo unico que los separa es el build.
 */
test('Windows 11 se distingue de Windows 10 por el build, no por la version mayor', () => {
  const base = { installationType: 'Client', majorVersion: 10, minorVersion: 0, name: 'x' }
  assert.equal(w.carpetaVirtio({ ...base, build: 19041 }), 'w10')
  assert.equal(w.carpetaVirtio({ ...base, build: 22631 }), 'w11')
})

test('las versiones de Server se separan por build', () => {
  const s = (build) => w.carpetaVirtio({ installationType: 'Server', majorVersion: 10, minorVersion: 0, build, name: 'x' })
  assert.equal(s(14393), '2k16')
  assert.equal(s(17763), '2k19')
  assert.equal(s(20348), '2k22')
  assert.equal(s(26100), '2k25')
})

test('Windows 7, 8 y 8.1 tienen carpeta propia: el ISO de virtio todavia los trae', () => {
  const c = (minor) => w.carpetaVirtio({ installationType: 'Client', majorVersion: 6, minorVersion: minor, build: 7601, name: 'x' })
  assert.equal(c(1), 'w7')
  assert.equal(c(2), 'w8')
  assert.equal(c(3), 'w8.1')
})

/**
 * El cruce que ya rompio una plantilla, segun el comentario de
 * `make-unattend.sh`. Aca la rama y la carpeta salen del mismo dato, asi que no
 * deberia poder fallar; el test queda para que el dia que alguien toque
 * `carpetaVirtio` se entere en el momento y no cuarenta minutos despues.
 */
test('drivers de cliente con rama server es un error, y al reves tambien', () => {
  assert.throws(() => w.assertCruceValido('w10', 'server'), /no corresponden/)
  assert.throws(() => w.assertCruceValido('2k22', 'client'), /no corresponden/)
  w.assertCruceValido('w10', 'client')
  w.assertCruceValido('2k22', 'server')
})

// --------------------------------------------------------------------------
// La clave
// --------------------------------------------------------------------------

/**
 * EL ERROR QUE DOCUMENTA `docs/plantillas.md`: la clave va con la EDICION que
 * instala el indice del WIM, no con el nombre del ISO. Este medio se llama
 * `..._iot_enterprise_ltsc_...` y sus dos indices son ediciones DISTINTAS:
 * el 1 es `EnterpriseS` y el 2 es `IoTEnterpriseS`, que lleva otra clave.
 */
test('el nombre del ISO engaña: cada indice tiene su propia edicion y su propia clave', () => {
  const [enterprise, iot] = w.parsearImagenes(fixture('wimlib-win10-ltsc.txt'))
  assert.equal(w.gvlkDe(enterprise), 'M7XTQ-FN8P6-TTKYV-9D4CC-J462D')
  // La de IoT es otra y no esta en la tabla: se pide a mano en vez de inventarla.
  assert.equal(w.gvlkDe(iot), null)
})

test('la clave de Server 2022 es la que ya estaba verificada en la documentacion', () => {
  assert.equal(w.GVLK['2k22:serverstandard'], 'VDYBN-27WPP-V4HQT-9VMD4-VMK7H')
  assert.equal(w.GVLK['2k22:serverdatacenter'], 'WX4NM-KYWYW-QJJR4-XV3QB-6VM33')
})

test('Standard y Datacenter del mismo ISO llevan claves distintas', () => {
  const ims = w.parsearImagenes(fixture('wimlib-server-2012r2.txt'))
  assert.notEqual(w.gvlkDe(ims[0]), w.gvlkDe(ims[2]))
})

// --------------------------------------------------------------------------
// El answer file
// --------------------------------------------------------------------------

function autounattendDe (fixtureName, indice = 0) {
  const imagen = w.parsearImagenes(fixture(fixtureName))[indice]
  return w.construirAutounattend({
    imagen,
    productKey: w.gvlkDe(imagen) || 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEE',
    carpetaVirtio: w.carpetaVirtio(imagen)
  })
}

test('el answer file instala el indice elegido y no otro', () => {
  const xml = autounattendDe('wimlib-server-2012r2.txt', 2) // indice 3
  assert.match(xml, /<Key>\/IMAGE\/INDEX<\/Key>\s*<Value>3<\/Value>/)
})

/**
 * Sin `viostor` cargado en WinPE el instalador no ve el disco virtio y se planta
 * en «no drives found». Las letras de unidad dependen del orden en que WinPE
 * detecto los cdrom, asi que se declaran todas las plausibles y WinPE ignora las
 * que no existen.
 */
test('los drivers se declaran para todas las letras plausibles de WinPE', () => {
  const xml = autounattendDe('wimlib-win10-ltsc.txt')
  for (const letra of ['D', 'E', 'F', 'G']) {
    assert.ok(xml.includes(`<Path>${letra}:\\viostor\\w10\\amd64</Path>`), `falta viostor en ${letra}:`)
  }
})

/**
 * `SkipMachineOOBE` y `SkipUserOOBE` estan deprecados y en la rama cliente hacen
 * que OOBE termine SIN procesar `<FirstLogonCommands>`, o sea sin ejecutar
 * `setup.ps1`. Eso fue exactamente lo que paso en el primer build de win10ltsc:
 * el sistema instalo bien, llego al escritorio, y la imagen salio a medio armar.
 */
test('el answer file NO lleva SkipMachineOOBE ni SkipUserOOBE', () => {
  const xml = autounattendDe('wimlib-win10-ltsc.txt')
  // Se buscan los ELEMENTOS: el archivo los nombra en el comentario de cabecera,
  // que es justamente donde queda anotado por que no estan.
  assert.ok(!/<SkipMachineOOBE>/.test(xml))
  assert.ok(!/<SkipUserOOBE>/.test(xml))
})

/**
 * Lo que SI saltea las pantallas de region y de teclado. Ningun `Hide*Page` las
 * cubre, y sin esto el build de la rama cliente se queda clavado en «Let's start
 * with region. Is this right?» esperando un clic que nunca llega.
 */
test('los locales van tambien en oobeSystem, que es lo que saltea la pagina de region', () => {
  const xml = autounattendDe('wimlib-win10-ltsc.txt')
  const oobe = xml.slice(xml.indexOf('pass="oobeSystem"'))
  assert.match(oobe, /Microsoft-Windows-International-Core"/)
  assert.match(oobe, /<InputLocale>0409:00000409<\/InputLocale>/)
})

test('los dos disparadores de setup.ps1 estan: SetupComplete.cmd y FirstLogonCommands', () => {
  const xml = autounattendDe('wimlib-win10-ltsc.txt')
  assert.match(xml, /SetupComplete\.cmd/)
  assert.match(xml, /<FirstLogonCommands>/)
  assert.match(xml, /payload\\setup\.ps1/)
})

/**
 * Los dos `Hide*` de cuenta en linea son de Windows 8 en adelante. En 6.x el
 * pase `oobeSystem` rechaza el componente entero por un elemento que su
 * manifiesto no declara, y el sintoma -- un build plantado en OOBE-- es
 * indistinguible a simple vista de los otros plantones conocidos.
 */
test('antes de Windows 8 no se emiten los Hide de cuenta en linea, que ese manifiesto no conoce', () => {
  // El corte es el build 9200 (Windows 8 / Server 2012), que es cuando aparecen
  // esos dos elementos. Server 2012 R2 es 9600: los soporta, y por eso el
  // fixture no sirve para este caso.
  const win7 = {
    index: 1, name: 'Windows 7 Professional', editionId: 'Professional',
    installationType: 'Client', majorVersion: 6, minorVersion: 1, build: 7601
  }
  const viejo = w.construirAutounattend({ imagen: win7, productKey: 'X', carpetaVirtio: 'w7' })
  assert.ok(!viejo.includes('HideOnlineAccountScreens'))

  const nuevo = autounattendDe('wimlib-win10-ltsc.txt')
  assert.ok(nuevo.includes('HideOnlineAccountScreens'))
  // Y el 2012 R2 del fixture SI los lleva, porque su build es 9600.
  assert.ok(autounattendDe('wimlib-server-2012r2.txt').includes('HideOnlineAccountScreens'))

  // El resto del pase tiene que seguir estando en los tres.
  for (const xml of [viejo, nuevo]) assert.match(xml, /<HideEULAPage>true<\/HideEULAPage>/)
})

test('el answer file generado es XML bien formado', () => {
  // Un answer file mal formado lo rechaza Windows Setup EN SILENCIO: se queda
  // esperando en la primera pantalla, y para enterarse hay que mirar la consola.
  const { execFileSync } = require('node:child_process')
  const os = require('node:os')
  for (const f of ['wimlib-win10-ltsc.txt', 'wimlib-server-2012r2.txt']) {
    const tmp = path.join(os.tmpdir(), `cibercp-test-unattend-${f}.xml`)
    fs.writeFileSync(tmp, autounattendDe(f))
    execFileSync('xmllint', ['--noout', tmp])
    fs.unlinkSync(tmp)
  }
})

test('la clave se escapa: un & en el XML rompe el archivo entero', () => {
  const imagen = w.parsearImagenes(fixture('wimlib-win10-ltsc.txt'))[0]
  const xml = w.construirAutounattend({
    imagen, productKey: 'A&B', carpetaVirtio: 'w10', computerName: '<x>'
  })
  assert.match(xml, /<Key>A&amp;B<\/Key>/)
  assert.match(xml, /<ComputerName>&lt;x&gt;<\/ComputerName>/)
})

// --------------------------------------------------------------------------
// El resumen que ve la pantalla
// --------------------------------------------------------------------------

test('una edicion sin drivers en el ISO de virtio se marca como no disponible', () => {
  const imagen = w.parsearImagenes(fixture('wimlib-server-2012r2.txt'))[0]
  const sinEsaCarpeta = w.describirEdicion(imagen, ['w10', 'w11', '2k22'])
  assert.equal(sinEsaCarpeta.virtio_dir, '2k12R2')
  assert.equal(sinEsaCarpeta.virtio_disponible, false)
  const conTodas = w.describirEdicion(imagen, ['2k12R2'])
  assert.equal(conTodas.virtio_disponible, true)
})
