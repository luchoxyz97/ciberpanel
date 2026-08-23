# ============================================================================
#  CIBERCP - Afinado del huesped Windows.
#
#  Corre DOS veces en la vida de una imagen, y a proposito:
#
#    - al armar la plantilla, desde `setup.ps1`, antes del sysprep;
#    - a mano sobre una plantilla ya armada, cuando hay que reafinarla sin
#      rehacerla entera.
#
#  Por eso todo lo de aca adentro es IDEMPOTENTE: correrlo dos veces tiene que
#  dar el mismo resultado que correrlo una.
#
#  Lo que hace, y el sintoma que arregla cada cosa:
#
#    1. Deja UN SOLO agente de SPICE.        El escritorio no seguia el tamano
#                                            de la ventana de la consola.
#    2. Cuenta de administrador por SID.     El usuario entraba a su maquina sin
#                                            ser administrador de nada.
#    3. KMS y activacion al iniciar sesion.  Windows sin activar.
#    4. Rendimiento y cero animaciones.      La consola se sentia a los tirones.
#    5. Nada de dormirse.                    Una VM en S3 no se puede ni borrar.
# ============================================================================

$ErrorActionPreference = 'Continue'

function Paso($m) { Write-Host "[afinar] $m" }

# El servidor de KMS. Un solo lugar donde cambiarlo.
$KMS = 'kms8.msguides.com'

# La clave de VOLUMEN (GVLK) de la edicion. No es un serial que valga por si
# solo: es la clave publica de Microsoft que le dice a Windows «tu licencia la
# concede un KMS», y sin ella `/ato` no tiene contra que activar.
#
# Se instala SIEMPRE, aunque parezca que ya esta: el sysprep /generalize puede
# dejar la imagen con la clave de la instalacion original, y ahi el /ato falla
# con un error que no menciona la clave por ningun lado.
$CLAVE = 'KBN8V-HFGQ4-MGXVD-347P6-PDQGT'

# Como se tiene que llamar la cuenta de administrador. Es lo que el panel le
# muestra al usuario en la pantalla de su sesion.
$USUARIO_ADMIN = 'Administrator'

# Servicios. Cada uno con su motivo; ninguno es "por las dudas".
$apagar = @{
    'SysMain'          = 'Superfetch: precarga leyendo disco, y aca no hay historial que precargar'
    'DiagTrack'        = 'telemetria'
    'dmwappushservice' = 'telemetria'
    'WSearch'          = 'indice de busqueda: indexa un disco que se borra en quince minutos'
    'MapsBroker'       = 'mapas sin conexion'
    'RetailDemo'       = 'modo demostracion de tienda'
    'WerSvc'           = 'informe de errores'
    'Spooler'          = 'cola de impresion: no hay impresoras, y es superficie de ataque'
    'wuauserv'         = 'Windows Update: en una sesion de quince minutos solo compite por CPU y red'
    'UsoSvc'           = 'orquestador de Windows Update'
    'WaaSMedicSvc'     = 'el que vuelve a prender Windows Update'
}


# ============================================================================
#  1. UN SOLO AGENTE DE SPICE
# ============================================================================
#
# El sintoma era "el resize dinamico no funciona en Windows 10". No estaba roto
# el resize: estaban instalados DOS agentes de SPICE a la vez.
#
#   Spice Agent 0.10.0-5        C:\Program Files\Spice Agent\vdservice.exe
#   SPICE Guest Tools 0.141     C:\Program Files (x86)\SPICE Guest Tools\64\...
#
# Los dos registran su servicio, los dos arrancan solos, y los dos intentan
# abrir el mismo puerto del canal virtio. Solo uno puede. Lo que quedaba en
# C:\Windows\Temp\vdagent.log era:
#
#   init_vio_serial::Failed opening \\.\Global\com.redhat.spice.0, error 5
#   restart_agent::Agent restarted too many times
#   stop::Service stopped
#
# Error 5 es ACCESO DENEGADO: el puerto ya lo tenia el otro. El perdedor se
# reinicia, vuelve a perder, y despues de unos cuantos intentos el servicio se
# rinde --- **y el que gano tambien**, porque el ciclo de reinicios lo termina
# tirando --. O sea que tener dos agentes no deja uno andando: deja CERO.
#
# Se queda el mas nuevo (el MSI `Spice Agent`) y se desinstala el viejo.

function Agentes-De-Spice {
    $claves = @(
        'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )
    Get-ItemProperty $claves -ErrorAction SilentlyContinue |
        Where-Object { $_.DisplayName -match 'SPICE Guest Tools|Spice Agent' }
}

Paso 'Dejando un solo agente de SPICE...'
$agentes = @(Agentes-De-Spice)
foreach ($a in $agentes) { Paso "  instalado: $($a.DisplayName) $($a.DisplayVersion)" }

$moderno = $agentes | Where-Object { $_.DisplayName -match '^Spice Agent' } | Select-Object -First 1
$viejo   = $agentes | Where-Object { $_.DisplayName -match '^SPICE Guest Tools' } | Select-Object -First 1

<#
    Desinstala en silencio una entrada de «Programas y caracteristicas».

    Hay tres formas distintas de escribir lo mismo y hay que soportar las tres,
    porque cada instalador registra la suya:

      MsiExec.exe /X{GUID}              un MSI
      "...\Uninstall xxx" /S            NSIS
      "...\unins000.exe" /VERYSILENT    Inno Setup

    Y hay una trampa que costo una pasada: spice-guest-tools registra su
    desinstalador SIN la extension --- `Uninstall spice-guest-tools` --- aunque
    en el disco el archivo es `Uninstall spice-guest-tools.exe`. Un `Test-Path`
    literal sobre lo que dice el registro da falso y parece que no esta.
#>
function Desinstalar-En-Silencio($entrada) {
    $cadena = $entrada.QuietUninstallString
    if (-not $cadena) { $cadena = $entrada.UninstallString }
    if (-not $cadena) { return $false }

    if ($cadena -match '(?i)msiexec') {
        if ($cadena -match '\{[0-9A-Fa-f-]{36}\}') {
            Start-Process 'msiexec.exe' -ArgumentList '/x', $Matches[0], '/qn', '/norestart' -Wait
            return $true
        }
        return $false
    }

    # Separar el ejecutable (entre comillas, o hasta el primer espacio si no las
    # lleva) de sus argumentos.
    if ($cadena -match '^\s*"([^"]+)"\s*(.*)$') { $exe = $Matches[1]; $args = $Matches[2] }
    else { $exe = $cadena.Trim(); $args = '' }

    if (-not (Test-Path -LiteralPath $exe) -and (Test-Path -LiteralPath "$exe.exe")) { $exe = "$exe.exe" }
    if (-not (Test-Path -LiteralPath $exe)) { return $false }

    # Si no vino de `QuietUninstallString` no hay argumentos de silencio: se
    # prueban los dos que existen. El que no corresponde lo ignora el otro.
    if (-not $args) { $args = '/S /VERYSILENT /SUPPRESSMSGBOXES /NORESTART' }
    Start-Process $exe -ArgumentList $args -Wait
    return $true
}

if ($moderno -and $viejo) {
    Paso "  hay dos: se quita $($viejo.DisplayName)"
    if (Desinstalar-En-Silencio $viejo) {
        # El desinstalador de NSIS se desprende y devuelve enseguida; hay que
        # esperar a que termine de verdad antes de mirar los servicios.
        for ($i = 1; $i -le 30; $i++) {
            if (-not (Agentes-De-Spice | Where-Object { $_.DisplayName -match '^SPICE Guest Tools' })) { break }
            Start-Sleep -Seconds 2
        }
        $quedo = Agentes-De-Spice | Where-Object { $_.DisplayName -match '^SPICE Guest Tools' }
        if ($quedo) { Paso '  ADVERTENCIA: el desinstalador corrio y la entrada sigue ahi' }
        else { Paso '  desinstalado' }
    } else {
        Paso "  ADVERTENCIA: no se pudo desinstalar ($($viejo.UninstallString))"
    }
} elseif (-not $agentes) {
    Paso '  ADVERTENCIA: no hay NINGUN agente de SPICE; la consola no va a cambiar de resolucion'
} else {
    Paso '  ya habia uno solo'
}

# El servicio que quede tiene que arrancar solo. Despues del ciclo de peleas
# puede haber quedado detenido, y `Automatic` no vuelve a intentarlo hasta el
# proximo arranque.
foreach ($s in (Get-Service | Where-Object { $_.Name -match '^(spice-agent|vdservice)$' })) {
    Set-Service -Name $s.Name -StartupType Automatic -ErrorAction SilentlyContinue
    if ($s.Status -ne 'Running') { Start-Service -Name $s.Name -ErrorAction SilentlyContinue }
    Paso "  servicio $($s.Name): $((Get-Service $s.Name).Status)"
}


# ============================================================================
#  2. LA CUENTA DE ADMINISTRADOR, POR SID
# ============================================================================
#
# Estas plantillas estan en espanol. La cuenta integrada NO se llama
# `Administrator`: se llama `Administrador`. El grupo tampoco es
# `Administrators`: es `Administradores`.
#
# Nombrarlos en ingles hacia que el clon terminara asi:
#
#     Administrador   deshabilitada   ...-500    <- la de verdad
#     Administrator   habilitada      ...-1002   <- la que creo cloudbase-init
#     Administradores: solo Administrador
#
# O sea, el usuario entraba a su maquina SIN ser administrador. Desde afuera eso
# no se ve como un permiso que falta: se ve como que no anda nada, no se instala
# nada, y los instaladores mueren sin decir por que.
#
# Los SID no dependen del idioma. Se la renombra al nombre que el panel promete,
# y con eso deja de importar el idioma para todo lo que venga despues --- incluido
# el CreateUserPlugin de cloudbase-init, que ya la encuentra y no fabrica una
# segunda ---.
#
# El equivalente del lado del panel esta en
# `backend/src/services/windowsAdminAccount.js`, y corre en cada clon. Esto es la
# red de seguridad para que la imagen sea correcta por si sola.

Paso 'Cuenta de administrador...'
$adm = Get-LocalUser | Where-Object { $_.SID.Value -like 'S-1-5-21-*-500' } | Select-Object -First 1
if ($adm) {
    if ($adm.Name -ne $USUARIO_ADMIN) {
        $choque = Get-LocalUser -Name $USUARIO_ADMIN -ErrorAction SilentlyContinue
        if ($choque) { Rename-LocalUser -SID $choque.SID -NewName ($USUARIO_ADMIN + '-viejo') -ErrorAction SilentlyContinue }
        Rename-LocalUser -SID $adm.SID -NewName $USUARIO_ADMIN -ErrorAction SilentlyContinue
        Paso "  renombrada de $($adm.Name) a $USUARIO_ADMIN"
    }
    Enable-LocalUser -SID $adm.SID -ErrorAction SilentlyContinue
    Set-LocalUser -SID $adm.SID -PasswordNeverExpires $true -ErrorAction SilentlyContinue
    $enGrupo = @(Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction SilentlyContinue |
        Where-Object { $_.SID.Value -eq $adm.SID.Value })
    if (-not $enGrupo.Count) {
        Add-LocalGroupMember -SID 'S-1-5-32-544' -Member $adm.SID -ErrorAction SilentlyContinue
        Paso '  agregada al grupo de administradores'
    }
    Paso "  $USUARIO_ADMIN habilitada y administradora"
} else {
    Paso '  ADVERTENCIA: no se encontro la cuenta integrada (SID -500)'
}


# ============================================================================
#  3. KMS, ACTIVACION, Y LO QUE SYSPREP DESHACE
# ============================================================================
#
# Aca hay DOS cosas que parecen distintas y son el mismo problema: hay ajustes
# que no sobreviven al `sysprep /generalize`, asi que ponerlos en la plantilla no
# alcanza --- hay que volver a ponerlos en cada clon ---.
#
#   LA ACTIVACION.  `sysprep /generalize` REARMA el temporizador de licencia a
#                   proposito: cada clon nace sin activar. Y aunque no lo
#                   hiciera, una activacion de KMS dura 180 dias.
#
#   LOS SERVICIOS.  Medido sobre un clon del 2026-08-23: `wuauserv` volvio a
#                   `Manual` y `SysMain` a `Automatic`, los dos deshabilitados en
#                   la plantilla. Windows los restablece en el pase de
#                   especializacion, y `WaaSMedicSvc` --- que existe justamente
#                   para eso --- vuelve a prender Windows Update por su cuenta.
#
# Por eso lo que se deja en la imagen no es el ajuste: es una TAREA que lo vuelve
# a aplicar. Corre como SYSTEM, al arrancar y al iniciar sesion, en segundo plano
# y sin ventana.
#
#   al arrancar        para que la maquina ya este activada y afinada antes de
#                      que el usuario vea el escritorio.
#   al iniciar sesion  como red, para el caso en que al arrancar la red todavia
#                      no estaba lista --- que es lo normal: el adaptador virtio
#                      levanta y cloudbase-init va un paso atras ---.

Paso "Instalando la clave de volumen y apuntando el KMS a $KMS..."
$slmgr = "$env:SystemRoot\System32\slmgr.vbs"
# El orden importa: primero la clave, despues el servidor, y recien ahi activar.
# Al reves, `/ato` sale a activar contra el servidor viejo con la clave vieja.
& cscript.exe //Nologo $slmgr /ipk $CLAVE          | ForEach-Object { Paso "  $_" }
& cscript.exe //Nologo $slmgr /skms "$KMS`:1688"   | ForEach-Object { Paso "  $_" }
& cscript.exe //Nologo $slmgr /ato                 | ForEach-Object { Paso "  $_" }

# El script de la tarea. Va aparte y no como un comando de una linea porque tiene
# que poder reintentar sin colgar el arranque.
$dirScripts = "$env:SystemRoot\Setup\Scripts"
New-Item -ItemType Directory -Path $dirScripts -Force | Out-Null

$arranque = @"
# ===========================================================================
#  Generado por CIBERCP (templates/payload/afinar.ps1).
#
#  Vuelve a aplicar, en CADA arranque de CADA clon, lo que el sysprep deshace.
#  No es defensa en profundidad: sin esto, cada maquina nace sin activar y con
#  Windows Update prendido.
# ===========================================================================
`$ErrorActionPreference = 'SilentlyContinue'

# --- Los servicios que Windows vuelve a prender ----------------------------
foreach (`$n in @($( ($apagar.Keys | ForEach-Object { "'$_'" }) -join ', ' ))) {
    if (-not (Get-Service -Name `$n -ErrorAction SilentlyContinue)) { continue }
    & sc.exe config `$n start= disabled | Out-Null
    Stop-Service -Name `$n -Force -ErrorAction SilentlyContinue
}

# --- Energia: que no se duerma ---------------------------------------------
# Una VM dormida se reporta `pmsuspended` a libvirt y el panel no la puede ni
# borrar; y del lado del usuario es una pantalla negra que no responde.
& powercfg.exe /setactive SCHEME_MIN | Out-Null
foreach (`$q in @('standby-timeout-ac','standby-timeout-dc','monitor-timeout-ac','monitor-timeout-dc',
                 'disk-timeout-ac','disk-timeout-dc','hibernate-timeout-ac','hibernate-timeout-dc')) {
    & powercfg.exe /change `$q 0 | Out-Null
}

# --- Activacion -------------------------------------------------------------
# Reintenta porque al arrancar la red puede no estar lista todavia.
`$slmgr = "`$env:SystemRoot\System32\slmgr.vbs"
for (`$i = 1; `$i -le 10; `$i++) {
    `$estado = (Get-CimInstance SoftwareLicensingProduct -Filter "PartialProductKey IS NOT NULL AND Name LIKE 'Windows%'" |
        Select-Object -First 1).LicenseStatus
    if (`$estado -eq 1) { break }   # 1 = con licencia. No hay nada mas que hacer.
    & cscript.exe //Nologo `$slmgr /ipk '$CLAVE'       | Out-Null
    & cscript.exe //Nologo `$slmgr /skms "$KMS`:1688"  | Out-Null
    & cscript.exe //Nologo `$slmgr /ato                | Out-Null
    Start-Sleep -Seconds 20
}
"@
[System.IO.File]::WriteAllText("$dirScripts\cibercp-arranque.ps1", $arranque, [System.Text.Encoding]::UTF8)

# La tarea vieja, de cuando esto solo activaba. Se saca para no dejar dos.
Unregister-ScheduledTask -TaskName 'CIBERCP-Activar' -Confirm:$false -ErrorAction SilentlyContinue
Remove-Item "$dirScripts\cibercp-activar.ps1" -Force -ErrorAction SilentlyContinue

$accion  = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$dirScripts\cibercp-arranque.ps1`""
$gatillos = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -AtLogOn))
$comoQuien = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest
$ajustes = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
Register-ScheduledTask -TaskName 'CIBERCP-Arranque' -Action $accion -Trigger $gatillos `
    -Principal $comoQuien -Settings $ajustes -Force -ErrorAction SilentlyContinue | Out-Null
Paso '  tarea CIBERCP-Arranque registrada (al arrancar y al iniciar sesion, como SYSTEM)'


# ============================================================================
#  4. RENDIMIENTO Y CERO ANIMACIONES
# ============================================================================
#
# Todo lo visual que se apaga aca tiene el mismo motivo, y no es el de siempre:
# no se trata de ahorrarle CPU al huesped, se trata de lo que VIAJA.
#
# Una consola SPICE manda la pantalla. Una animacion de medio segundo --- un menu
# que se desvanece, una ventana que se minimiza --- son treinta cuadros de
# diferencias que hay que comprimir, mandar por un enlace de 170 ms y volver a
# dibujar, para mostrar algo que el usuario no pidio. Con transparencias es peor:
# cada cuadro cambia una region grande, asi que ni siquiera comprime bien.
#
# Apagarlas no es "hacerlo feo". Es la diferencia entre una consola que responde
# y una que va a los tirones.

Paso 'Rendimiento y animaciones...'

# --- Lo que aplica a TODO usuario nuevo -------------------------------------
#
# Va en la colmena del usuario PREDETERMINADO, que es la plantilla desde la que
# Windows arma el perfil de cada cuenta nueva. Escribir en HKCU no serviria: el
# HKCU de este momento es el de SYSTEM, y el usuario del clon todavia no existe.
$colmena = 'HKLM:\CIBERCP_DEFAULT'
& reg.exe load 'HKLM\CIBERCP_DEFAULT' "$env:SystemDrive\Users\Default\NTUSER.DAT" 2>&1 | Out-Null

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

if (Test-Path $colmena) {
    # «Ajustar para obtener el mejor rendimiento», que es lo que hace la casilla
    # de Opciones de rendimiento. El 2 significa exactamente eso.
    Poner "$colmena\Software\Microsoft\Windows\CurrentVersion\Explorer\VisualEffects" 'VisualFXSetting' 2 'DWord'

    # La mascara de efectos. Cada bit es una animacion; este valor es el que
    # Windows escribe cuando se elige «mejor rendimiento».
    Poner "$colmena\Control Panel\Desktop" 'UserPreferencesMask' ([byte[]](0x90,0x12,0x03,0x80,0x10,0x00,0x00,0x00)) 'Binary'
    Poner "$colmena\Control Panel\Desktop" 'MenuShowDelay'   '0' 'String'
    # Arrastrar mostrando el contenido de la ventana redibuja la pantalla entera
    # en cada pixel de movimiento. Con el contorno, viaja un rectangulo.
    Poner "$colmena\Control Panel\Desktop" 'DragFullWindows' '0' 'String'
    Poner "$colmena\Control Panel\Desktop\WindowMetrics" 'MinAnimate' '0' 'String'

    # Fondo liso y negro. Un fondo con foto es, en una consola remota, una imagen
    # grande que hay que mandar cada vez que se descubre un pedazo de escritorio.
    # Uno liso comprime a casi nada.
    Poner "$colmena\Control Panel\Desktop" 'WallPaper' '' 'String'
    Poner "$colmena\Control Panel\Colors"  'Background' '0 0 0' 'String'

    # Transparencias del sistema: cada cuadro cambia regiones grandes.
    Poner "$colmena\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize" 'EnableTransparency' 0 'DWord'

    $avanzado = "$colmena\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced"
    Poner $avanzado 'TaskbarAnimations'   0 'DWord'
    Poner $avanzado 'ListviewAlphaSelect' 0 'DWord'
    Poner $avanzado 'ListviewShadow'      0 'DWord'
    Poner $avanzado 'IconsOnly'           1 'DWord'   # sin miniaturas: no se leen archivos para dibujar iconos
    Poner $avanzado 'ShowTaskViewButton'  0 'DWord'
    Poner $avanzado 'TaskbarDa'           0 'DWord'   # widgets de Windows 11
    Poner $avanzado 'ShowCortanaButton'   0 'DWord'
    Poner "$colmena\Software\Microsoft\Windows\CurrentVersion\Search" 'SearchboxTaskbarMode' 0 'DWord'

    Poner "$colmena\Software\Microsoft\Windows\DWM" 'EnableAeroPeek' 0 'DWord'
    Poner "$colmena\Software\Microsoft\Windows\DWM" 'AlwaysHibernateThumbnails' 0 'DWord'

    # El «contenido sugerido»: Windows baja e instala aplicaciones solo. En una
    # maquina que vive quince minutos, eso es ancho de banda y disco tirados.
    $entrega = "$colmena\Software\Microsoft\Windows\CurrentVersion\ContentDeliveryManager"
    foreach ($v in @('SilentInstalledAppsEnabled','SystemPaneSuggestionsEnabled','SoftLandingEnabled',
                     'SubscribedContent-338388Enabled','SubscribedContent-338389Enabled',
                     'SubscribedContent-310093Enabled','PreInstalledAppsEnabled','OemPreInstalledAppsEnabled')) {
        Poner $entrega $v 0 'DWord'
    }
    Paso '  colmena del usuario predeterminado escrita'
} else {
    Paso '  ADVERTENCIA: no se pudo montar la colmena del usuario predeterminado'
}

[gc]::Collect()
& reg.exe unload 'HKLM\CIBERCP_DEFAULT' 2>&1 | Out-Null

# --- Lo que aplica a la maquina ---------------------------------------------

# La animacion de bienvenida del primer inicio de sesion. Son varios segundos de
# circulitos, y en una maquina que se crea de cero para cada sesion, esos
# segundos son lo primero que ve el usuario.
Poner 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System' 'EnableFirstLogonAnimation' 0 'DWord'
# La pantalla de bloqueo: una pantalla mas entre el usuario y su escritorio.
Poner 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\Personalization' 'NoLockScreen' 1 'DWord'
# Telemetria.
Poner 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\DataCollection' 'AllowTelemetry' 0 'DWord'
# Informe de errores: sube volcados de memoria de una maquina que ya no existe.
Poner 'HKLM:\SOFTWARE\Microsoft\Windows\Windows Error Reporting' 'Disabled' 1 'DWord'
# Prefetch y Superfetch: adivinan que se va a usar leyendo del disco. En una
# maquina que arranca de cero cada vez, no hay historial que adivinar.
Poner 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' 'EnablePrefetcher' 0 'DWord'
Poner 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Memory Management\PrefetchParameters' 'EnableSuperfetch' 0 'DWord'

# Servicios. La tabla esta declarada arriba de todo, porque la usan DOS lugares:
# esto y el script de arranque que la vuelve a aplicar en cada clon.
foreach ($n in $apagar.Keys) {
    $s = Get-Service -Name $n -ErrorAction SilentlyContinue
    if (-not $s) { continue }
    Stop-Service -Name $n -Force -ErrorAction SilentlyContinue
    # `sc.exe config` y no `Set-Service` para WaaSMedicSvc: ese rechaza que le
    # cambien el arranque por la via normal.
    & sc.exe config $n start= disabled 2>&1 | Out-Null
    Paso "  servicio $n deshabilitado ($($apagar[$n]))"
}
Poner 'HKLM:\SOFTWARE\Policies\Microsoft\Windows\WindowsUpdate\AU' 'NoAutoUpdate' 1 'DWord'

# Defender se queda PRENDIDO. La gente navega desde estas maquinas y apagarle el
# antivirus a un ciber es una decision distinta de "que ande rapido". Lo que se
# apaga es el trabajo de fondo, que es lo que se siente: los analisis
# programados, los recuperados y el envio de muestras.
try {
    Set-MpPreference -DisableCatchupFullScan $true -DisableCatchupQuickScan $true `
        -ScanAvgCPULoadFactor 20 -MAPSReporting 0 -SubmitSamplesConsent 2 -ErrorAction SilentlyContinue
    Paso '  Defender: proteccion en tiempo real INTACTA, trabajo de fondo al minimo'
} catch { }

# Tareas programadas que solo tienen sentido en una maquina que vive meses.
$tareas = @(
    '\Microsoft\Windows\Defrag\ScheduledDefrag',
    '\Microsoft\Windows\Application Experience\Microsoft Compatibility Appraiser',
    '\Microsoft\Windows\Application Experience\ProgramDataUpdater',
    '\Microsoft\Windows\Customer Experience Improvement Program\Consolidator',
    '\Microsoft\Windows\Customer Experience Improvement Program\UsbCeip',
    '\Microsoft\Windows\DiskDiagnostic\Microsoft-Windows-DiskDiagnosticDataCollector',
    '\Microsoft\Windows\Windows Error Reporting\QueueReporting'
)
foreach ($t in $tareas) {
    Disable-ScheduledTask -TaskPath (Split-Path $t) -TaskName (Split-Path $t -Leaf) -ErrorAction SilentlyContinue | Out-Null
}
Paso '  tareas programadas de mantenimiento deshabilitadas'

# El desfragmentador sobre un disco virtual disperso es peor que inutil: reescribe
# bloques que en el host no estan donde el huesped cree, y **infla el qcow2**.
& sc.exe config defragsvc start= disabled 2>&1 | Out-Null

# Restaurar sistema: puntos de restauracion de una maquina que se borra entera.
Disable-ComputerRestore -Drive "$env:SystemDrive\" -ErrorAction SilentlyContinue


# ============================================================================
#  5. QUE NO SE DUERMA
# ============================================================================
#
# No es una comodidad. Una VM que entra en S3 se reporta `pmsuspended` a libvirt,
# y eso rompio cosas de verdad: el borrado la daba por apagada, hacia `undefine`,
# y le sacaba el disco de abajo a un QEMU vivo. Ademas, del lado del usuario, una
# consola contra una maquina dormida es una pantalla negra que no responde.
#
# Y la hibernacion se apaga aparte: `hiberfil.sys` ocupa en el disco tanto como
# la RAM de la maquina, dentro de una imagen que se copia para cada clon.

Paso 'Energia...'
& powercfg.exe /setactive SCHEME_MIN 2>&1 | Out-Null          # Alto rendimiento
foreach ($q in @('standby-timeout-ac','standby-timeout-dc','monitor-timeout-ac','monitor-timeout-dc',
                 'disk-timeout-ac','disk-timeout-dc','hibernate-timeout-ac','hibernate-timeout-dc')) {
    & powercfg.exe /change $q 0 2>&1 | Out-Null
}
& powercfg.exe /hibernate off 2>&1 | Out-Null
Paso '  alto rendimiento, sin suspension, sin hibernacion'

Paso 'Afinado terminado.'
