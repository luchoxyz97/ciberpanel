'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const { parseInspectorXml, parseAplicaciones } = require('../src/services/osInspect')

const fixture = (n) => fs.readFileSync(path.join(__dirname, 'fixtures', n), 'utf8')

/**
 * El fixture de Linux es la salida REAL de `virt-inspector` sobre una VM de
 * produccion (AlmaLinux 10.2), capturada tal cual. El de Windows sigue el
 * formato documentado en `man virt-inspector`, porque no hay una VM Windows en
 * este host para capturarla.
 */

test('linux: familia, variante y nombre lindo', () => {
  const r = parseInspectorXml(fixture('virt-inspector-linux.xml'))
  assert.equal(r.family, 'linux')
  assert.equal(r.name, 'AlmaLinux release 10.2 (Lavender Lion)')
  // `distro` habla el mismo vocabulario que `os_templates.os_variant`.
  assert.equal(r.variant, 'redhat-based')
  assert.equal(r.hostname, 'luchoxyz97.com')
})

test('linux: no inventa una rama de Windows', () => {
  // `windows_branch` es NULL en Linux, igual que en `os_templates`.
  assert.equal(parseInspectorXml(fixture('virt-inspector-linux.xml')).windowsBranch, null)
})

test('windows: familia y RAMA servidor', () => {
  const r = parseInspectorXml(fixture('virt-inspector-windows.xml'))
  assert.equal(r.family, 'windows')
  assert.equal(r.name, 'Windows Server 2022 Standard')
  // Es el dato que `os_templates.windows_branch` venia declarando a mano y que
  // acá sale solo de la inspeccion del disco.
  assert.equal(r.windowsBranch, 'server')
})

test('windows: la rama viene en minusculas, como el enum de la base', () => {
  // virt-inspector emite `Server`/`Client` con mayuscula; la columna es
  // enum('client','server'). Sin normalizar, el INSERT falla.
  const xml = fixture('virt-inspector-windows.xml').replace('Server</product_variant>', 'Client</product_variant>')
  assert.equal(parseInspectorXml(xml).windowsBranch, 'client')
})

test('windows: no se guarda "windows" como variante', () => {
  // `distro` en Windows viene literalmente `windows`, que ya esta en `family`:
  // repetirlo en la variante no aporta nada y ensucia la pantalla.
  assert.equal(parseInspectorXml(fixture('virt-inspector-windows.xml')).variant, null)
})

test('un disco sin sistema operativo devuelve null, no revienta', () => {
  // Es la respuesta normal de una VM recien creada y todavia vacia.
  assert.equal(parseInspectorXml('<?xml version="1.0"?>\n<operatingsystems/>\n'), null)
  assert.equal(parseInspectorXml(''), null)
  assert.equal(parseInspectorXml(null), null)
})

test('sin product_name se arma un nombre con lo que haya', () => {
  // Preferible a devolver `null` y perder que se detecto algo.
  const xml = `<operatingsystems><operatingsystem>
    <name>linux</name><distro>debian</distro>
    <major_version>13</major_version><minor_version>5</minor_version>
  </operatingsystem></operatingsystems>`
  assert.equal(parseInspectorXml(xml).name, 'debian 13.5')
})

test('una rama desconocida no se guarda', () => {
  // La columna es un enum: cualquier cosa que no sea client/server tiene que
  // quedar en NULL en vez de hacer fallar el UPDATE.
  const xml = fixture('virt-inspector-windows.xml').replace('Server</product_variant>', 'Embedded</product_variant>')
  assert.equal(parseInspectorXml(xml).windowsBranch, null)
})

/**
 * El listado de aplicaciones es lo que le permite al preflight de publicacion
 * decir «esta imagen no trae cloud-init» ANTES de que la plantilla salga al
 * catalogo, en vez de descubrirlo con un cliente adentro.
 */
test('se leen los nombres de los paquetes instalados, normalizados a minusculas', () => {
  const xml = `<applications>
    <application><name>cloud-init</name><version>24.1</version></application>
    <application><name>QEMU-Guest-Agent</name></application>
  </applications>`
  assert.deepEqual(parseAplicaciones(xml), ['cloud-init', 'qemu-guest-agent'])
})

test('sin bloque de aplicaciones la respuesta es una lista vacia, no un error', () => {
  assert.deepEqual(parseAplicaciones(fixture('virt-inspector-linux.xml')), [])
  assert.deepEqual(parseAplicaciones(null), [])
})
