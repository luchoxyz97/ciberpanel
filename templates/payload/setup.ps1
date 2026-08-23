# ============================================================================
#  CIBERCP - Post-instalacion de la plantilla Windows (corre una sola vez,
#  disparado por FirstLogonCommands de autounattend.xml).
#
#  Deja la imagen lista para clonar: drivers virtio, qemu-guest-agent, el
#  agente de escritorio de SPICE (para que la pantalla siga el tamano de la
#  ventana de la consola), cloudbase-init apuntando al datasource NoCloud (el
#  mismo seed ISO que genera el panel para Linux), RDP habilitado, y sysprep
#  /generalize al final para que cada clon arranque como una maquina nueva.
# ============================================================================

$ErrorActionPreference = 'Stop'
$log = 'C:\cibercp-setup.log'
function Log($m) {
    $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $m
    Write-Host $line
    Add-Content -Path $log -Value $line
}

trap {
    Log "ERROR: $_"
    Log $_.ScriptStackTrace
    # No sysprepear una imagen a medio armar: dejar la VM encendida para poder
    # diagnosticar por la consola que fallo.
    Start-Sleep -Seconds 86400
}

# Guardia de reentrada. Hay DOS disparadores -- `SetupComplete.cmd` y
# `<FirstLogonCommands>` -- porque en la rama cliente de Windows el segundo no es
# confiable (ver payload/SetupComplete.cmd). Si los dos llegaran a correr, el
# segundo reinstalaria los MSI y volveria a lanzar sysprep sobre una imagen ya
# generalizada.
if (Test-Path $log) {
    # ${log} con llaves y no $log: en PowerShell, los dos puntos pegados a un
    # nombre de variable son el separador de AMBITO o de unidad --- $env:PATH,
    # $script:x, C: --- asi que "$log:" no parsea. Y no es un error en tiempo de
    # ejecucion: el parser rechaza el ARCHIVO ENTERO antes de correr una linea,
    # con «la referencia de variable no es valida».
    Write-Host "Ya hay un ${log}: la post-instalacion ya corrio o esta corriendo. Se sale."
    exit 0
}

Log '=== CIBERCP: post-instalacion iniciada ==='

# --- Ubicar los medios por marcador, no por letra de unidad -----------------
# Las letras bailan segun el orden en que Windows monta los cdrom; buscar el
# archivo marcador es lo unico estable.
$payload = $null
$virtio  = $null
foreach ($d in (Get-PSDrive -PSProvider FileSystem)) {
    $root = $d.Root
    if (-not $payload -and (Test-Path (Join-Path $root 'payload\CIBERCP_PAYLOAD'))) { $payload = Join-Path $root 'payload' }
    if (-not $virtio  -and (Test-Path (Join-Path $root 'virtio-win-gt-x64.msi')))  { $virtio  = $root }
}
if (-not $payload) { throw 'No se encontro el medio de payload (marcador CIBERCP_PAYLOAD)' }
Log "payload = $payload"
Log "virtio  = $virtio"

# --- Drivers virtio + qemu-guest-agent --------------------------------------
if ($virtio) {
    $gt = Join-Path $virtio 'virtio-win-gt-x64.msi'
    Log 'Instalando virtio-win guest tools...'
    $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$gt`"", '/qn', '/norestart') -Wait -PassThru
    Log "  virtio-win-gt exit=$($p.ExitCode)"

    $ga = Join-Path $virtio 'guest-agent\qemu-ga-x86_64.msi'
    if (Test-Path $ga) {
        Log 'Instalando qemu-guest-agent...'
        $p = Start-Process msiexec.exe -ArgumentList @('/i', "`"$ga`"", '/qn', '/norestart') -Wait -PassThru
        Log "  qemu-ga exit=$($p.ExitCode)"
    }
} else {
    Log 'ADVERTENCIA: no se encontro el ISO de virtio-win'
}

# --- Agente de escritorio de SPICE -------------------------------------------
# Es lo que hace que la pantalla del huesped SIGA EL TAMANO de la ventana de la
# consola del panel: el cliente le pide la resolucion por el canal del agente
# (com.redhat.spice.0). Sin esto la consola funciona y suena igual, pero el
# escritorio se queda con la resolucion con la que arranco.
#
# ---------------------------------------------------------------------------
# YA NO SE INSTALA `spice-guest-tools.exe`, Y ES A PROPOSITO
# ---------------------------------------------------------------------------
#
# El agente ya lo trae el ISO de virtio, como `Spice Agent 0.10.5`. Instalar
# ademas el bundle suelto de spice-space (`SPICE Guest Tools 0.141`) dejaba DOS
# agentes, cada uno con su servicio, peleando por el mismo puerto del canal
# virtio. Lo que quedaba en C:\Windows\Temp\vdagent.log era:
#
#   init_vio_serial::Failed opening \\.\Global\com.redhat.spice.0, error 5
#   restart_agent::Agent restarted too many times
#   stop::Service stopped
#
# Error 5 es ACCESO DENEGADO: el puerto lo tenia el otro. El que pierde se
# reinicia, vuelve a perder, y al rato el servicio se rinde --- **y el que gano
# tambien** ---. O sea que tener dos agentes no deja uno andando: deja CERO, y el
# escritorio no sigue el tamano de la ventana de la consola. Asi se reporto:
# "el resize dinamico no funciona en Windows 10".
#
# `afinar.ps1` desinstala el viejo si por lo que sea aparecen los dos, que es lo
# que hace falta para arreglar una plantilla que ya estaba armada.
Log 'El agente de SPICE viene con los guest tools de virtio; no se instala otro.'

# --- Cloudbase-Init ----------------------------------------------------------
# RUN_SERVICE_AS_LOCAL_SYSTEM=1 hace falta para que pueda configurar la red y
# crear usuarios. No se le pasa la opcion de sysprep del MSI: el sysprep lo
# corremos nosotros al final, con nuestro propio unattend.
$cbi = Join-Path $payload 'CloudbaseInitSetup_x64.msi'
Log 'Instalando cloudbase-init...'
$p = Start-Process msiexec.exe -ArgumentList @(
    '/i', "`"$cbi`"", '/qn', '/norestart',
    'RUN_SERVICE_AS_LOCAL_SYSTEM=1',
    '/l*v', 'C:\cibercp-cloudbase-init-msi.log'
) -Wait -PassThru
Log "  cloudbase-init exit=$($p.ExitCode)"
if ($p.ExitCode -ne 0) { throw "El MSI de cloudbase-init fallo con codigo $($p.ExitCode)" }

$cbiDir = 'C:\Program Files\Cloudbase Solutions\Cloudbase-Init'
if (-not (Test-Path $cbiDir)) { throw "cloudbase-init no quedo instalado en $cbiDir" }

Log 'Escribiendo configuracion de cloudbase-init...'
Copy-Item (Join-Path $payload 'cloudbase-init.conf')          (Join-Path $cbiDir 'conf\cloudbase-init.conf')          -Force
Copy-Item (Join-Path $payload 'cloudbase-init-unattend.conf') (Join-Path $cbiDir 'conf\cloudbase-init-unattend.conf') -Force

# --- RDP ---------------------------------------------------------------------
# El panel expone RDP por un puerto alto ofuscado via DNAT en el host; adentro
# de la VM el servicio sigue en el 3389 estandar.
Log 'Habilitando RDP...'
Set-ItemProperty -Path 'HKLM:\System\CurrentControlSet\Control\Terminal Server' -Name 'fDenyTSConnections' -Value 0
# NLA queda ACTIVADO (mas seguro). El .rdp que genera el panel manda
# credenciales, asi que no molesta al usuario.
Set-ItemProperty -Path 'HKLM:\System\CurrentControlSet\Control\Terminal Server\WinStations\RDP-Tcp' -Name 'UserAuthentication' -Value 1
Enable-NetFirewallRule -DisplayGroup 'Remote Desktop' -ErrorAction SilentlyContinue
New-NetFirewallRule -DisplayName 'CIBERCP RDP 3389' -Direction Inbound -Protocol TCP -LocalPort 3389 -Action Allow -ErrorAction SilentlyContinue | Out-Null

# Responder al ping: el panel lo usa como chequeo de vida basico.
New-NetFirewallRule -DisplayName 'CIBERCP ICMP in' -Direction Inbound -Protocol ICMPv4 -IcmpType 8 -Action Allow -ErrorAction SilentlyContinue | Out-Null

# --- Brave, a nivel maquina --------------------------------------------------
# A nivel MAQUINA y no por usuario: en el ciber cada sesion es una cuenta recien
# creada, y un navegador instalado en el perfil de otro no existe para ella. Asi
# se habia perdido: estaba en un perfil que el clon no hereda.
$brave = Join-Path $payload 'instalar-brave.ps1'
if (Test-Path $brave) {
    Log 'Instalando Brave a nivel maquina...'
    try { & $brave -Origen $payload 2>&1 | ForEach-Object { Log "  $_" } }
    catch { Log "  ADVERTENCIA: fallo la instalacion de Brave: $_" }
} else {
    Log 'No esta instalar-brave.ps1 en el payload: la plantilla sale sin Brave.'
}

# --- Afinado -----------------------------------------------------------------
# Un solo agente de SPICE, la cuenta de administrador por SID, el KMS con su
# tarea de activacion, cero animaciones y nada de dormirse. Vive en su propio
# archivo porque tambien hay que poder correrlo sobre una plantilla YA armada,
# sin rehacerla; el porque de cada cosa esta ahi adentro.
$afinar = Join-Path $payload 'afinar.ps1'
if (Test-Path $afinar) {
    Log 'Afinando el huesped...'
    try { & $afinar 2>&1 | ForEach-Object { Log "  $_" } }
    catch { Log "  ADVERTENCIA: fallo el afinado: $_" }
} else {
    Log 'ADVERTENCIA: no esta afinar.ps1 en el payload; la plantilla sale sin afinar.'
}

# --- Ajustes de plantilla ----------------------------------------------------
Log 'Aplicando ajustes de plantilla...'

# Zona horaria por defecto (la VM la puede cambiar despues).
tzutil /s 'Argentina Standard Time' 2>$null

# Apagar Server Manager en cada login (solo aplica a Server).
$smKey = 'HKLM:\SOFTWARE\Microsoft\ServerManager'
if (Test-Path $smKey) { Set-ItemProperty -Path $smKey -Name 'DoNotOpenServerManagerAtLogon' -Value 1 -ErrorAction SilentlyContinue }

# IE ESC afuera: hace inusable cualquier navegador en un server recien armado.
$escAdmin = 'HKLM:\SOFTWARE\Microsoft\Active Setup\Installed Components\{A509B1A7-37EF-4b3f-8CFC-4F3A74704073}'
if (Test-Path $escAdmin) { Set-ItemProperty -Path $escAdmin -Name 'IsInstalled' -Value 0 -ErrorAction SilentlyContinue }

# --- Red de seguridad para la rama CLIENTE de Windows ------------------------
# En los SKU cliente (Windows 10/11, LTSC incluido) la cuenta Administrator
# integrada llega DESHABILITADA a cada clon: la apaga
# `capisp.dll::DisableAdministratorIfApplicable`, tanto en el sysprep de esta
# imagen como en el pase `specialize` del primer arranque de CADA clon. Una VM
# puede terminar con la contrasena correcta y el login fallando igual, que fue
# exactamente el sintoma de la plantilla Windows 10 LTSC.
#
# `SetupComplete.cmd` es el unico hook que corre DESPUES de ese `specialize`,
# como SYSTEM y antes de cualquier inicio de sesion. El panel escribe ahi su
# propio par de archivos al clonar (backend/src/services/windowsFirstBoot.js);
# esto es la red de seguridad para cuando esa inyeccion no corre -- una plantilla
# clonada a mano, un host sin libguestfs-- y para que la imagen sea correcta por
# si sola.
#
# El .cmd de la plantilla NO lleva ninguna contrasena: solo habilita la cuenta y
# le cede el paso al .ps1 del panel si esta.
$esCliente = (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -Name InstallationType -ErrorAction SilentlyContinue).InstallationType -eq 'Client'
Log "InstallationType = cliente: $esCliente"

if ($esCliente) {
    Log 'Rama cliente: instalando SetupComplete.cmd de respaldo...'
    $scriptsDir = 'C:\Windows\Setup\Scripts'
    New-Item -ItemType Directory -Path $scriptsDir -Force | Out-Null
    # CRLF explicito: cmd.exe con LF solo se come la ultima linea.
    $lineas = @(
        '@echo off',
        'net user Administrator /active:yes',
        'if exist "%SystemRoot%\Setup\Scripts\cibercp-firstboot.ps1" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SystemRoot%\Setup\Scripts\cibercp-firstboot.ps1" >> "%SystemRoot%\Temp\cibercp-firstboot.log" 2>&1',
        'exit /b 0'
    )
    [System.IO.File]::WriteAllText("$scriptsDir\SetupComplete.cmd", ($lineas -join "`r`n") + "`r`n", [System.Text.Encoding]::ASCII)
    Log "  escrito $scriptsDir\SetupComplete.cmd"
}

# --- Limpieza antes del sysprep ---------------------------------------------
Log 'Limpiando...'
Remove-Item 'C:\Windows\Temp\*' -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item "$env:TEMP\*"       -Recurse -Force -ErrorAction SilentlyContinue

# --- Lo que sysprep exige de los Appx, y por que NO se arregla borrando -------
#
# Sysprep se NIEGA a generalizar si un paquete Appx esta instalado para UN
# usuario y no figura como aprovisionado para todos:
#
#   SYSPRP Package Microsoft.DesktopAppInstaller_1.29.290.0_x64__8wekyb3d8bbwe
#          was installed for a user, but not provisioned for all users.
#   SYSPRP Failed to remove apps for the current user: 0x80073cf2.
#   SYSPRP ... 'SysprepGeneralizeValidate' ... dwRet = 0x3cf2
#
# y aborta con «no pudo validar la instalacion de Windows», que no nombra ningun
# paquete: el nombre esta solo en
# C:\Windows\System32\Sysprep\Panther\setuperr.log.
#
# La primera version de esto los QUITABA, y estaba mal por los dos lados:
#
#   Se llevaba puesto lo que no debia.  Calculadora, Bloc de notas, Notepad++,
#       la Tienda: todo lo que alguien instale a mano cae en la definicion,
#       porque instalar desde la Tienda es exactamente «instalado para un
#       usuario y no aprovisionado». La plantilla salia sin las aplicaciones por
#       las que uno se toma el trabajo de armar una plantilla.
#
#   Y ademas no alcanzaba.  El paquete que de verdad bloqueo el sysprep de
#       Windows 11 --- Microsoft.DesktopAppInstaller, el motor de winget --- tiene
#       NonRemovable = True y Windows se niega a quitarlo (0x80070032). Ninguna
#       lista de exclusiones lo iba a arreglar: el que sobrevivia era justo el
#       que molestaba.
#
# Lo que sysprep pide no es que el paquete no este: es que este APROVISIONADO. Y
# aprovisionar, para un paquete ya instalado, es escribir dos valores en
#
#   HKLM\SOFTWARE\...\Appx\AppxAllUserStore\Applications\<PackageFullName>
#       Path    = <InstallLocation>\AppxManifest.xml
#       Regions = all
#
# que es la clave que lee `Get-AppxProvisionedPackage`, y la misma que sysprep
# escribe por su cuenta --- en la rama `Staged` --- para todo lo que encuentra en
# WindowsApps con su manifiesto entero.
#
# `Add-AppxProvisionedPackage` no sirve para esto: pide el .appx o el
# .msixbundle original, que de un paquete ya instalado no se tiene --- falla con
# 0x8051100f contra el InstallLocation --- y bajarlo de la Tienda con
# `winget download` exige autenticacion de Entra ID.
#
# El efecto es el que se buscaba desde el principio, y uno mas: sysprep valida, y
# las aplicaciones quedan aprovisionadas, o sea que cada clon las recibe para su
# usuario nuevo en vez de perderlas.
#
# Las de sistema (SignatureKind = System, las de C:\Windows\SystemApps) se
# saltean: viven en la rama InboxApplications, sysprep nunca se quejo de una, y
# escribirles esta clave no arregla nada que este roto.
$CLAVE_TODOS = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Appx\AppxAllUserStore\Applications'

Log 'Aprovisionando los Appx que sysprep exigiria quitar...'
$yaEstan = @((Get-AppxProvisionedPackage -Online -ErrorAction SilentlyContinue).DisplayName)
$sueltos = @(Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue |
    Where-Object {
        $yaEstan -notcontains $_.Name -and
        $_.SignatureKind -ne 'System' -and
        $_.InstallLocation
    })
if ($sueltos.Count -eq 0) {
    Log '  no habia ninguno'
} else {
    foreach ($paq in $sueltos) {
        $manifiesto = Join-Path $paq.InstallLocation 'AppxManifest.xml'
        # Sin manifiesto no hay nada que aprovisionar: es un resto de un paquete
        # a medio quitar, y sysprep tambien lo ignora («Ignoring package because
        # manifest file ... does not exist»).
        if (-not (Test-Path $manifiesto)) { continue }
        $clave = Join-Path $CLAVE_TODOS $paq.PackageFullName
        New-Item -Path $clave -Force -ErrorAction SilentlyContinue | Out-Null
        New-ItemProperty -Path $clave -Name Path    -Value $manifiesto -PropertyType String -Force -ErrorAction SilentlyContinue | Out-Null
        New-ItemProperty -Path $clave -Name Regions -Value 'all'       -PropertyType String -Force -ErrorAction SilentlyContinue | Out-Null
        Log ('  ' + $paq.PackageFullName)
    }
}

# --- Sysprep -----------------------------------------------------------------
# /generalize borra el SID y los drivers especificos -> cada clon es una
# maquina nueva. /shutdown deja el qcow2 en estado consistente para clonar.
# El unattend de cloudbase-init es el que hace que el servicio arranque en el
# primer boot del clon y lea el seed NoCloud.
#
# El reintento no es paranoia: si queda UN paquete que no se pudo aprovisionar
# --- porque perdio el manifiesto, o porque aparecio algo despues de la vuelta de
# arriba --- sysprep falla en la validacion, ANTES de tocar nada, y lo nombra en
# su propio log. Entonces se lo quita y se prueba de nuevo.
#
# Que se quite SOLO lo que sysprep nombro es la diferencia que importa: es la
# unica forma de no volver a la version que barria con las aplicaciones del
# usuario «por las dudas». Si el que estorba resulta imposible de quitar, se
# corta ahi en vez de reintentar en vano; la VM queda encendida y el log de
# Panther dice cual es.
$PANTHER = 'C:\Windows\System32\Sysprep\Panther\setuperr.log'

function Rechazado-Por-Sysprep ($lineasPrevias) {
    if (-not (Test-Path $PANTHER)) { return $null }
    $nuevas = @(Get-Content $PANTHER -ErrorAction SilentlyContinue | Select-Object -Skip $lineasPrevias)
    $m = $nuevas | Select-String -Pattern 'SYSPRP Package (\S+) was installed for a user' | Select-Object -Last 1
    if ($m) { return $m.Matches[0].Groups[1].Value }
    return $null
}

Log 'Ejecutando sysprep /generalize /oobe /shutdown ...'
Add-Content -Path $log -Value '=== CIBERCP: SETUP OK, sysprep lanzado ==='
for ($intento = 1; $intento -le 10; $intento++) {
    $previas = 0
    if (Test-Path $PANTHER) { $previas = @(Get-Content $PANTHER -ErrorAction SilentlyContinue).Count }

    & 'C:\Windows\System32\Sysprep\Sysprep.exe' `
        /generalize /oobe /shutdown /quiet `
        /unattend:"$cbiDir\conf\Unattend.xml"

    # Si valido, la maquina ya se esta apagando y nada de lo que sigue importa.
    Start-Sleep -Seconds 20

    $culpable = Rechazado-Por-Sysprep $previas
    if (-not $culpable) {
        Log "  sysprep no nombro ningun paquete en el intento $intento; si sigue encendida, mirar $PANTHER"
        break
    }
    Log "  sysprep rechazo $culpable -- se lo quita y se reintenta"
    Remove-AppxPackage -Package $culpable -AllUsers -ErrorAction SilentlyContinue
    if (Get-AppxPackage -AllUsers | Where-Object { $_.PackageFullName -eq $culpable }) {
        Log "  no se pudo quitar ${culpable}: se corta aca para no reintentar en vano"
        break
    }
}
