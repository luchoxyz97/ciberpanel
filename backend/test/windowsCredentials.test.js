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

test('verifica el resultado y lo informa con OK/FALLO', () => {
  // Sin este eco no se puede distinguir "se aplico" de "corrio y no hizo nada",
  // que es exactamente el modo de falla de cloudbase-init que motivo el modulo.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpQQ#7' })
  assert.match(script, /ValidateCredentials\(\$u, \$p\)/)
  assert.match(script, /Write-Output 'OK'/)
  assert.match(script, /Write-Output 'FALLO'/)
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
