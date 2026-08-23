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

test('pasa la credencial por variable, no interpolada en la linea del comando', () => {
  // Interpolar el valor directo en la linea es lo que haria que un caracter
  // especial la partiera. Con variables, PowerShell no vuelve a parsear el
  // contenido.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpZZ#7' })
  assert.match(script, /ConvertTo-SecureString \$p -AsPlainText -Force/)
  assert.doesNotMatch(script, /-Password .*VpZZ#7/)
})

test('informa los TRES hechos por separado, que son tres fallas distintas', () => {
  /*
    Sin este eco no se puede distinguir "se aplico" de "corrio y no hizo nada",
    que es el modo de falla de cloudbase-init que motivo el modulo. Y son TRES
    hechos, no uno:

      pwd      la contrasena entro
      enabled  la cuenta quedo habilitada. En los SKU CLIENTE capisp.dll la
               deshabilita en cada specialize, asi que la clave puede quedar
               perfecta y el login fallar igual (Windows 10 LTSC).
      admin    la cuenta es administradora de la maquina. Sobre una plantilla en
               espanol el alta en el grupo se hacia por el nombre en ingles y
               fallaba en silencio: el usuario entraba y no podia instalar nada.

    Un unico OK/FALLO no puede nombrar ninguno de los dos ultimos.
  */
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpQQ#7' })
  assert.match(script, /CIBERCP pwd=\{0\} enabled=\{1\} admin=\{2\}/)
})

test('habilita la cuenta, que es la mitad que faltaba en Windows 10 LTSC', () => {
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpEE#7' })
  assert.match(script, /Enable-LocalUser -SID \$adm\.SID/)
})

test('nombra la cuenta y el grupo por SID, que es lo unico que no depende del idioma', () => {
  /*
    Es el bug entero. Las plantillas del ciber estan en espanol: la cuenta
    integrada se llama `Administrador` y el grupo `Administradores`. Medido sobre
    cb-8 el 2026-08-22, lo que quedaba en cada clon era:

        Administrador   deshabilitada   ...-500   <- la de verdad
        Administrator   habilitada      ...-1002  <- la que se creo sola
        Administradores: solo Administrador

    O sea que el usuario entraba a su maquina SIN ser administrador de nada.
  */
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpSS#7' })
  assert.match(script, /S-1-5-21-\*-500/, 'la cuenta integrada se busca por su SID')
  assert.match(script, /S-1-5-32-544/, 'el grupo de administradores tambien')
  assert.doesNotMatch(script, /-Group 'Administrators'/, 'nombrar el grupo en ingles es el bug')
})

test('no usa ValidateCredentials, que da falso negativo sobre una cuenta deshabilitada', () => {
  // Ademas de no separar los dos hechos, su `Add-Type` dispara verificacion
  // Authenticode y se cuelga en un huesped sin salida a internet -- que es
  // exactamente el estado que este modulo existe para reparar.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpRR#7' })
  assert.doesNotMatch(script, /ValidateCredentials/)
  assert.doesNotMatch(script, /AccountManagement/)
})

test('el exito de la contrasena se decide por excepcion, no por texto', () => {
  // La salida de cualquier comando de Windows esta traducida al idioma del
  // huesped: buscar "command completed successfully" funcionaria solo en ingles.
  // `-ErrorAction Stop` dentro de un try/catch no depende de ningun texto.
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpTT#7' })
  assert.match(script, /-ErrorAction Stop/)
  assert.match(script, /\$pwdOk = 1/)
  assert.doesNotMatch(script, /completed successfully/i)
})

test('no usa wmic, que ya no viene en los builds recientes de Windows', () => {
  const script = buildCredentialScript({ adminUser: 'Administrator', password: 'VpWW#7' })
  assert.doesNotMatch(script, /wmic/i)
  assert.match(script, /Set-LocalUser -SID \$adm\.SID -PasswordNeverExpires \$true/)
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
