'use strict'

/**
 * La cuenta de administrador del huésped, buscada POR SID y no por nombre.
 *
 * ------------------------------------------------------------------------
 * EL BUG QUE ORIGINA ESTE ARCHIVO
 * ------------------------------------------------------------------------
 *
 * Las plantillas de Windows del ciber están localizadas en español. En un
 * Windows en español la cuenta integrada NO se llama `Administrator`: se llama
 * `Administrador`. Y el grupo de administradores no es `Administrators`: es
 * `Administradores`.
 *
 * Los tres caminos que el panel tiene para dejar lista la cuenta ---
 * `cloudInit`, `windowsFirstBoot` y `windowsCredentials` --- la nombraban en
 * inglés. Lo que pasaba en cada clon, medido sobre `cb-8` el 2026-08-22:
 *
 *     Name                Enabled   SID
 *     Administrador       False     S-1-5-21-...-500     <- la de verdad
 *     Administrator       True      S-1-5-21-...-1002    <- la que se creó sola
 *
 *     Miembros de Administradores (S-1-5-32-544):
 *       DESKTOP-0LIQV4P\Administrador                    <- la deshabilitada
 *
 * O sea: `net user Administrator <clave>` no encontraba a nadie, el
 * `CreateUserPlugin` de cloudbase-init creaba una cuenta NUEVA con ese nombre, y
 * el alta en el grupo fallaba porque el grupo tampoco se llama así. El usuario
 * entraba a su máquina **sin ser administrador de nada**, con el Administrador
 * verdadero apagado al lado.
 *
 * Desde afuera eso no se ve como "falta un permiso". Se ve como que las cosas no
 * andan: no se instala nada, los instaladores mueren sin decir por qué, y un
 * navegador que se instala por usuario --- Brave, entre otros --- ni siquiera
 * llega a copiarse. Fue así como se reportó.
 *
 * ------------------------------------------------------------------------
 * LA REGLA
 * ------------------------------------------------------------------------
 *
 * Los SID son los mismos en todos los idiomas y en todas las versiones:
 *
 *     S-1-5-21-<dominio>-500   la cuenta de administrador integrada
 *     S-1-5-32-544             el grupo local de administradores
 *
 * El nombre, en cambio, cambia con el idioma del sistema, con el idioma de la
 * INTERFAZ, y encima se puede renombrar. Nombrar por nombre es correcto sólo por
 * casualidad.
 *
 * Así que este script hace siempre lo mismo, en este orden:
 *
 *   1. Encuentra la integrada por su SID, se llame como se llame.
 *   2. La renombra al nombre que el panel le promete al usuario. Con eso deja de
 *      importar el idioma para todo lo que venga después, incluido el
 *      `CreateUserPlugin` de cloudbase-init, que ya la encuentra y no fabrica
 *      una segunda.
 *   3. La habilita. Hace falta SIEMPRE y no es defensa en profundidad: en los
 *      SKU cliente, `capisp.dll::DisableAdministratorIfApplicable` la apaga en
 *      el pase `specialize` de CADA clon.
 *   4. Le pone la contraseña de la sesión.
 *   5. La mete en el grupo de administradores por el SID del grupo.
 */

/** La cuenta integrada. El sufijo es fijo; el prefijo cambia por máquina. */
const SID_ADMIN_INTEGRADO = 'S-1-5-21-*-500'

/** El grupo local de administradores. Este SID es fijo, entero. */
const SID_GRUPO_ADMINS = 'S-1-5-32-544'

/**
 * PowerShell que deja la cuenta de administrador usable.
 *
 * Se devuelve como texto y no se ejecuta acá porque los tres llamadores la hacen
 * llegar al huésped de maneras distintas: uno la escribe en el disco apagado,
 * otro la manda por el agente, y el tercero la mete adentro del user-data de
 * cloudbase-init.
 *
 * La contraseña se interpola entre comillas simples, que en PowerShell son
 * literales. `generateWindowsPassword` produce sólo `[A-Za-z0-9]` más un prefijo
 * y un sufijo fijos, así que no puede traer una comilla que cierre la cadena. Si
 * ese alfabeto cambia, esto hay que revisarlo.
 *
 * @param {object} opts
 * @param {string} opts.adminUser  cómo se va a llamar la cuenta
 * @param {string} [opts.password] si falta, no se toca la contraseña
 * @param {boolean} [opts.conInforme] agrega una línea `CIBERCP ...` al final,
 *   que es como `windowsCredentials` comprueba que salió bien
 */
function scriptDeCuentaAdmin ({ adminUser, password = null, conInforme = false }) {
  const lineas = [
    `$u = '${adminUser}'`,
    password === null ? null : `$p = '${password}'`,
    '$pwdOk = 0',
    '',
    '# 1. La integrada, POR SID. El nombre no sirve: en espanol es Administrador.',
    `$adm = Get-LocalUser | Where-Object { $_.SID.Value -like '${SID_ADMIN_INTEGRADO}' } | Select-Object -First 1`,
    '',
    '# 2. Renombrarla al nombre que el panel le prometio al usuario. Ademas de que',
    '#    coincida con lo que dice la pantalla, es lo que evita que el',
    '#    CreateUserPlugin de cloudbase-init cree una SEGUNDA cuenta con ese',
    '#    nombre y sin permisos, que es lo que venia pasando.',
    'if ($adm -and $adm.Name -ne $u) {',
    '    $choque = Get-LocalUser -Name $u -ErrorAction SilentlyContinue',
    '    # Si ya hay una impostora con ese nombre --- la que creo un arranque',
    '    # anterior, cuando esto estaba roto --- primero se le saca el nombre. No',
    '    # se la borra: puede tener el perfil del usuario adentro.',
    '    if ($choque) { Rename-LocalUser -SID $choque.SID -NewName ($u + \'-viejo\') -ErrorAction SilentlyContinue }',
    '    Rename-LocalUser -SID $adm.SID -NewName $u -ErrorAction SilentlyContinue',
    '}',
    '',
    '# Red de seguridad: si por lo que sea no aparecio la integrada, se sigue con',
    '# la que se llame asi. Peor es no hacer nada.',
    'if (-not $adm) { $adm = Get-LocalUser -Name $u -ErrorAction SilentlyContinue }',
    '',
    'if ($adm) {',
    '    # 3. Habilitarla. No es defensa en profundidad: capisp.dll la apaga en el',
    '    #    pase specialize de CADA clon.',
    '    Enable-LocalUser -SID $adm.SID -ErrorAction SilentlyContinue',
    '',
    password === null
      ? '    # 4. (esta pasada no toca la contrasena)'
      : [
          '    # 4. La contrasena. Con -ErrorAction Stop y try/catch porque hace falta',
          '    #    saber si ENTRO: sin eso, una politica de complejidad que la rechaza',
          '    #    se ve exactamente igual que un exito.',
          '    try {',
          '        Set-LocalUser -SID $adm.SID -Password (ConvertTo-SecureString $p -AsPlainText -Force) -ErrorAction Stop',
          '        $pwdOk = 1',
          '    } catch { }'
        ].join('\n'),
    '    Set-LocalUser -SID $adm.SID -PasswordNeverExpires $true -ErrorAction SilentlyContinue',
    '',
    '    # 5. Y al grupo, POR EL SID DEL GRUPO: en espanol se llama Administradores.',
    `    $enElGrupo = @(Get-LocalGroupMember -SID '${SID_GRUPO_ADMINS}' -ErrorAction SilentlyContinue |`,
    '        Where-Object { $_.SID.Value -eq $adm.SID.Value })',
    `    if (-not $enElGrupo.Count) { Add-LocalGroupMember -SID '${SID_GRUPO_ADMINS}' -Member $adm.SID -ErrorAction SilentlyContinue }`,
    '}'
  ].filter((l) => l !== null)

  if (conInforme) {
    lineas.push(
      '',
      '# Los TRES hechos por separado. Son tres modos de falla distintos y hasta',
      '# ahora dos de ellos no se podian nombrar: la contrasena puede quedar',
      '# perfecta con la cuenta apagada (Windows 10 LTSC), y la cuenta puede',
      '# quedar prendida y con clave pero fuera del grupo de administradores ---',
      '# que fue lo que se reporto como "no anda nada".',
      '$adm = Get-LocalUser -Name $u -ErrorAction SilentlyContinue',
      `$esAdmin = @(Get-LocalGroupMember -SID '${SID_GRUPO_ADMINS}' -ErrorAction SilentlyContinue |`,
      '    Where-Object { $adm -and $_.SID.Value -eq $adm.SID.Value }).Count',
      'Write-Output ("CIBERCP pwd={0} enabled={1} admin={2}" -f [int]$pwdOk, [int][bool]$adm.Enabled, [int][bool]$esAdmin)'
    )
  }

  return lineas.join('\n')
}

module.exports = { scriptDeCuentaAdmin, SID_ADMIN_INTEGRADO, SID_GRUPO_ADMINS }
