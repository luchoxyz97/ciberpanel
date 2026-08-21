'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { cmdWrapper, firstBootScript } = require('../src/services/windowsFirstBoot')
const cloudInit = require('../src/services/cloudInit')

/**
 * Los dos archivos que el panel escribe en el disco del clon antes de su primer
 * arranque. Corren adentro de la maquina del cliente, una sola vez, y nadie los
 * mira: si estan mal, el sintoma es "la contrasena del panel no anda" y no hay
 * ningun error en ningun log del panel. Por eso se prueban aca.
 */

test('el .cmd va con CRLF, que es lo que cmd.exe sabe leer', () => {
  // Con LF solo, cmd.exe se come la ultima linea del archivo.
  const cmd = cmdWrapper()
  assert.ok(cmd.includes('\r\n'), 'el .cmd no tiene saltos CRLF')
  assert.doesNotMatch(cmd, /[^\r]\n/, 'hay un LF suelto sin su CR')
})

test('el .cmd invoca al .ps1 por una ruta que no depende de la letra de unidad', () => {
  // %SystemRoot% y no C:\ pelado: la letra puede no ser C en un clon.
  const cmd = cmdWrapper()
  assert.match(cmd, /%SystemRoot%\\Setup\\Scripts\\cibercp-firstboot\.ps1/)
  assert.match(cmd, /-ExecutionPolicy Bypass/)
})

test('habilita la cuenta, que es lo que capisp.dll deshabilita en cada specialize', () => {
  // Sin esto, en los SKU cliente la contrasena se aplica y el login falla igual.
  // Es LA razon de ser de este modulo.
  const ps1 = firstBootScript({ adminUser: 'Administrator', password: 'VpAbc123#7' })
  assert.match(ps1, /net user \$u \/active:yes/)
})

test('fija la contrasena por variable, no interpolada en la linea del comando', () => {
  const ps1 = firstBootScript({ adminUser: 'Administrator', password: 'VpZZ#7' })
  assert.match(ps1, /\$p = 'VpZZ#7'/)
  assert.match(ps1, /net user \$u \$p/)
  assert.doesNotMatch(ps1, /net user Administrator VpZZ#7/)
})

test('el script se borra a si mismo: la contrasena en claro no sobrevive al arranque', () => {
  // Sin esto quedaria en el disco del cliente, para siempre, un archivo con la
  // contrasena legible.
  const ps1 = firstBootScript({ adminUser: 'Administrator', password: 'VpQQ#7' })
  assert.match(ps1, /Remove-Item -LiteralPath \$PSCommandPath -Force/)
})

test('deja una marca en el registro que permite verificar sin mandar la contrasena', () => {
  const ps1 = firstBootScript({ adminUser: 'Administrator', password: 'VpWW#7' })
  assert.match(ps1, /HKLM:\\SOFTWARE\\CIBERCP/)
  assert.match(ps1, /FirstBootCreds/)
})

test('no usa wmic, que ya no viene en los builds recientes de Windows', () => {
  const ps1 = firstBootScript({ adminUser: 'Administrator', password: 'VpEE#7' })
  assert.doesNotMatch(ps1, /wmic/i)
  assert.match(ps1, /Set-LocalUser -Name \$u -PasswordNeverExpires \$true/)
})

test('la contrasena generada no puede cerrar la comilla simple del script', () => {
  // Mismo guardia que en windowsCredentials: el script encierra la contrasena en
  // comillas simples de PowerShell. Si el alfabeto de `generateWindowsPassword`
  // llegara a incluir una comilla simple, la cadena se cerraria antes de tiempo.
  for (let i = 0; i < 200; i++) {
    assert.doesNotMatch(cloudInit.generateWindowsPassword(), /'/)
  }
})
