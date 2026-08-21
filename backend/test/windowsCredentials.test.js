'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const windowsCredentials = require('../src/services/windowsCredentials')
const cloudInit = require('../src/services/cloudInit')

const { buildCredentialScript } = windowsCredentials

test('interpola el usuario y la contrasena', () => {
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpAbc123def45#7' })
  assert.match(script, /\$u = 'Administrator'/)
  assert.match(script, /\$p = 'VpAbc123def45#7'/)
})

test('pasa la credencial a net user por variable, no interpolada en el comando', () => {
  // Interpolar el valor directo en la linea del `net user` es lo que haria que un
  // caracter especial la partiera. Con variables, PowerShell no vuelve a parsear
  // el contenido.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpZZ#7' })
  assert.match(script, /net user \$u \$p/)
  assert.doesNotMatch(script, /net user Administrator VpZZ#7/)
})

test('informa por separado si la contrasena entro y si la cuenta quedo habilitada', () => {
  // Sin este eco no se puede distinguir "se aplico" de "corrio y no hizo nada",
  // que es el modo de falla de cloudbase-init que motivo el modulo. Y son DOS
  // hechos, no uno: en los SKU CLIENTE de Windows la cuenta Administrator llega
  // deshabilitada (capisp.dll), asi que la contrasena puede quedar perfecta y el
  // login fallar igual. Un unico OK/FALLO no puede nombrar ese caso, que es el
  // que se dio en Windows 10 LTSC.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpQQ#7' })
  assert.match(script, /CIBERCP pwd=\{0\} enabled=\{1\}/)
  assert.match(script, /\$pwdOk = \(\$LASTEXITCODE -eq 0\)/)
  assert.match(script, /Get-LocalUser -Name \$u/)
})

test('habilita la cuenta, que es la mitad que faltaba en Windows 10 LTSC', () => {
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpEE#7' })
  assert.match(script, /net user \$u \/active:yes/)
})

test('no usa ValidateCredentials, que da falso negativo sobre una cuenta deshabilitada', () => {
  // Ademas de no separar los dos hechos, su `Add-Type` dispara verificacion
  // Authenticode y se cuelga en un huesped sin salida a internet -- que es
  // exactamente el estado que este modulo existe para reparar.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpRR#7' })
  assert.doesNotMatch(script, /ValidateCredentials/)
  assert.doesNotMatch(script, /AccountManagement/)
})

test('el codigo de salida de net user, no su texto, decide si la contrasena entro', () => {
  // La salida de `net user` esta traducida al idioma del huesped: buscar "command
  // completed successfully" funcionaria solo en ingles.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpTT#7' })
  assert.match(script, /\$LASTEXITCODE/)
  assert.doesNotMatch(script, /completed successfully/i)
})

test('no usa wmic, que ya no viene en los builds recientes de Windows', () => {
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpWW#7' })
  assert.doesNotMatch(script, /wmic/i)
  assert.match(script, /Set-LocalUser -Name \$u -PasswordNeverExpires \$true/)
})

test('la contrasena generada no puede cerrar la comilla simple del script', () => {
  // El script encierra la contrasena en comillas simples de PowerShell. Si el
  // alfabeto de `generateWindowsPassword` llegara a incluir una comilla simple,
  // la cadena se cerraria antes de tiempo y el script se romperia. Este test es
  // el que avisa si ese alfabeto cambia.
  for (let i = 0; i < 200; i++) {
    const pass = cloudInit.generateWindowsPassword()
    assert.doesNotMatch(pass, /'/, `la contrasena ${pass} tiene una comilla simple`)
    assert.match(pass, /^[A-Za-z0-9#]+$/)
  }
})
