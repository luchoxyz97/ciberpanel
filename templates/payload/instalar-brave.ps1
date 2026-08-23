# ============================================================================
#  CIBERCP - Brave, instalado A NIVEL MAQUINA.
#
#  ------------------------------------------------------------------------
#  POR QUE NO SE USA EL INSTALADOR DE BRAVE
#  ------------------------------------------------------------------------
#
#  Porque no termina. El instalador que publica Brave es un metainstalador de
#  Omaha --- el mismo actualizador de Google Chrome --- y lanzado desde la sesion
#  0, que es donde corre el agente de QEMU, se queda esperando para siempre:
#  `BraveUpdate.exe` arranca, no consume CPU, no escribe ni una linea de log, y
#  el proceso padre nunca vuelve. Se probo con `--system-level`, con
#  `/silent /install` y el tag de Omaha, y las dos veces igual.
#
#  Lo mismo con el `setup.exe` de Chromium que viene adentro de una instalacion
#  ya hecha: `--install-archive=chrome.7z --system-level` sale con codigo 50 sin
#  escribir log.
#
#  Asi que se despliega a mano, que ademas resulta ser LO QUE CONVIENE aca:
#  la instalacion normal deja el servicio actualizador de Brave corriendo de
#  fondo, y en una maquina que vive quince minutos y se destruye, un actualizador
#  es puro consumo --- baja parches para una imagen que se va a borrar ---.
#
#  ------------------------------------------------------------------------
#  QUE ES UNA INSTALACION DE CHROMIUM, EN REALIDAD
#  ------------------------------------------------------------------------
#
#  Mucho menos de lo que parece. `chrome.7z` trae el arbol entero:
#
#      Chrome-bin\brave.exe            el lanzador
#      Chrome-bin\chrome_proxy.exe
#      Chrome-bin\<version>\           todo lo demas
#
#  y el navegador anda con solo copiar eso a su lugar. Lo unico que agrega el
#  instalador de verdad, y que aca se hace a mano, es que el sistema lo CONOZCA:
#  la ruta de aplicacion, la entrada de «Programas y caracteristicas», el registro
#  como navegador para poder elegirlo por omision, y los accesos directos.
#
#  Los accesos directos van en las carpetas de TODOS LOS USUARIOS y no en un
#  perfil: en un ciber cada sesion es un usuario recien creado, y un acceso
#  directo en un perfil que no existe todavia no le sirve a nadie.
# ============================================================================

param(
    # Donde estan `chrome.7z` (y opcionalmente `setup.exe`).
    [string]$Origen = 'C:\Windows\Temp\brave'
)

$ErrorActionPreference = 'Continue'
function Paso($m) { Write-Host "[brave] $m" }

$DESTINO = "$env:ProgramFiles\BraveSoftware\Brave-Browser\Application"
$EXE     = "$DESTINO\brave.exe"

$archivo = Join-Path $Origen 'chrome.7z'
if (-not (Test-Path $archivo)) { Paso "no esta ${archivo}: no hay nada que instalar"; exit 1 }

# ---- 1. Desempaquetar -------------------------------------------------------
$sieteZip = @("$env:ProgramFiles\7-Zip\7z.exe", "${env:ProgramFiles(x86)}\7-Zip\7z.exe") |
    Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $sieteZip) { Paso 'falta 7-Zip, que es con lo que se abre chrome.7z'; exit 1 }

$tmp = Join-Path $env:TEMP 'cibercp-brave'
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Paso 'desempaquetando chrome.7z...'
& $sieteZip x $archivo "-o$tmp" -y | Out-Null

$bin = Join-Path $tmp 'Chrome-bin'
if (-not (Test-Path (Join-Path $bin 'brave.exe'))) { Paso 'el paquete no trae Chrome-bin\brave.exe'; exit 1 }

# ---- 2. Copiar a Archivos de programa --------------------------------------
Paso "copiando a $DESTINO..."
New-Item -ItemType Directory -Path $DESTINO -Force | Out-Null
# `robocopy` y no `Copy-Item`: son 175 archivos y 80 carpetas, y `/MIR` deja el
# destino exactamente igual al origen aunque ya hubiera una version anterior.
& robocopy.exe $bin $DESTINO /MIR /NFL /NDL /NJH /NJS /NP /R:2 /W:2 | Out-Null
if (-not (Test-Path $EXE)) { Paso 'la copia no dejo brave.exe en su lugar'; exit 1 }

$version = (Get-Item $EXE).VersionInfo.ProductVersion
Paso "Brave $version en su lugar"

# ---- 3. Que el sistema lo conozca ------------------------------------------
<#
    Escribe UN valor en el registro, creando la clave si falta.

    El `Test-Path` de adelante no es una optimizacion: es lo unico que hace que
    esto funcione. `New-Item -Force` sobre una clave que YA EXISTE no la deja
    como esta --- la BORRA y la vuelve a crear vacia ---, asi que llamar a esta
    funcion varias veces sobre la misma clave iba tirando los valores anteriores
    y sobrevivia unicamente el ultimo.

    Se encontro por casualidad: de la clave de Brave en «Programas y
    caracteristicas», donde se escriben siete valores, habia quedado uno solo.
    Lo mismo le pasaba a cada clave del afinado que lleva mas de un valor
    --- que son casi todas ---.
#>
function Poner($ruta, $nombre, $valor, $tipo = 'String') {
    if (-not (Test-Path $ruta)) { New-Item -Path $ruta -Force -ErrorAction SilentlyContinue | Out-Null }
    New-ItemProperty -Path $ruta -Name $nombre -Value $valor -PropertyType $tipo -Force -ErrorAction SilentlyContinue | Out-Null
}

# La ruta de aplicacion: es lo que hace que `brave` escrito en Ejecutar o en la
# barra de direcciones del Explorador encuentre el programa.
$appPath = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\brave.exe'
Poner $appPath '(Default)' $EXE
Poner $appPath 'Path' $DESTINO

# La entrada de «Programas y caracteristicas». No es cosmetica: es como el panel
# --- y cualquier inventario --- se entera de que Brave esta instalado.
$desinst = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\BraveSoftware Brave-Browser'
Poner $desinst 'DisplayName'     'Brave'
Poner $desinst 'DisplayVersion'  $version
Poner $desinst 'Publisher'       'Brave Software Inc'
Poner $desinst 'InstallLocation' $DESTINO
Poner $desinst 'DisplayIcon'     $EXE
Poner $desinst 'NoModify'        1 'DWord'
Poner $desinst 'NoRepair'        1 'DWord'
# Desinstalar es borrar la carpeta y las claves: no hay instalador que deshacer.
Poner $desinst 'UninstallString' "cmd.exe /c rmdir /s /q `"$DESTINO`""

# Registro como NAVEGADOR. Sin esto Brave anda igual, pero no aparece en
# «Aplicaciones predeterminadas» y no se lo puede elegir para abrir un enlace.
$cliente = 'HKLM:\SOFTWARE\Clients\StartMenuInternet\Brave'
Poner $cliente '(Default)' 'Brave'
Poner "$cliente\DefaultIcon" '(Default)' "$EXE,0"
Poner "$cliente\shell\open\command" '(Default)' "`"$EXE`""
Poner "$cliente\Capabilities" 'ApplicationName'        'Brave'
Poner "$cliente\Capabilities" 'ApplicationIcon'        "$EXE,0"
Poner "$cliente\Capabilities" 'ApplicationDescription' 'Navegador Brave'
foreach ($ext in @('.htm', '.html')) { Poner "$cliente\Capabilities\FileAssociations" $ext 'BraveHTML' }
foreach ($pro in @('http', 'https')) { Poner "$cliente\Capabilities\URLAssociations" $pro 'BraveHTML' }
Poner 'HKLM:\SOFTWARE\RegisteredApplications' 'Brave' 'SOFTWARE\Clients\StartMenuInternet\Brave\Capabilities'
Poner 'HKLM:\SOFTWARE\Classes\BraveHTML' '(Default)' 'Documento HTML de Brave'
Poner 'HKLM:\SOFTWARE\Classes\BraveHTML\shell\open\command' '(Default)' "`"$EXE`" -- `"%1`""

# ---- 4. Accesos directos para TODOS ----------------------------------------
# En las carpetas comunes, no en un perfil: el usuario de cada sesion todavia no
# existe cuando esto corre.
$wsh = New-Object -ComObject WScript.Shell
foreach ($carpeta in @("$env:ProgramData\Microsoft\Windows\Start Menu\Programs", "$env:PUBLIC\Desktop")) {
    if (-not (Test-Path $carpeta)) { continue }
    $lnk = $wsh.CreateShortcut((Join-Path $carpeta 'Brave.lnk'))
    $lnk.TargetPath = $EXE
    $lnk.WorkingDirectory = $DESTINO
    $lnk.IconLocation = "$EXE,0"
    $lnk.Description = 'Navegador Brave'
    $lnk.Save()
}
Paso 'accesos directos creados para todos los usuarios'

# ---- 5. Que no moleste en el primer arranque -------------------------------
#
# En un ciber, cada sesion es un primer arranque. Sin esto, TODOS los usuarios se
# comen la bienvenida, el pedido de ser navegador por omision y la importacion de
# datos de otro navegador --- todas las veces ---.
$prefs = @'
{
  "distribution": {
    "skip_first_run_ui": true,
    "suppress_first_run_bubble": true,
    "make_chrome_default": false,
    "make_chrome_default_for_user": false,
    "do_not_create_desktop_shortcut": true,
    "do_not_create_quick_launch_shortcut": true,
    "do_not_create_taskbar_shortcut": true,
    "do_not_launch_chrome": true,
    "verbose_logging": false,
    "import_bookmarks": false,
    "import_history": false,
    "import_home_page": false,
    "import_search_engine": false,
    "suppress_default_browser_prompt_for_version": "999.0.0.0"
  },
  "first_run_tabs": [ "brave://newtab" ]
}
'@
[System.IO.File]::WriteAllText("$DESTINO\initial_preferences", $prefs, (New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText("$DESTINO\master_preferences", $prefs, (New-Object System.Text.UTF8Encoding($false)))

# Politicas de empresa. Apagan lo que en una maquina prestada solo estorba, y de
# paso ahorran red: la telemetria y la busqueda de actualizaciones de un navegador
# que se borra en quince minutos.
$pol = 'HKLM:\SOFTWARE\Policies\BraveSoftware\Brave'
Poner $pol 'DefaultBrowserSettingEnabled' 0 'DWord'
Poner $pol 'MetricsReportingEnabled'      0 'DWord'
Poner $pol 'PromotionalTabsEnabled'       0 'DWord'
Poner $pol 'BraveRewardsDisabled'         1 'DWord'
Poner $pol 'BraveWalletDisabled'          1 'DWord'
Poner $pol 'BraveVPNDisabled'             1 'DWord'
Poner $pol 'BraveAIChatEnabled'           0 'DWord'
Poner $pol 'ComponentUpdatesEnabled'      0 'DWord'

Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
Paso "listo: Brave $version instalado a nivel maquina en $DESTINO"
