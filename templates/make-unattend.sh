#!/bin/bash
# ============================================================================
#  Genera autounattend.xml + el ISO de respuestas para una plantilla Windows.
#
#  Uso: make-unattend.sh <slug> <indice-wim> <dir-drivers-virtio> <clave> [rama]
#    slug        nombre corto de la plantilla (win2022, win10ltsc)
#    indice-wim  indice de la edicion dentro de sources/install.wim
#    dir-drivers subcarpeta de version en el ISO virtio-win (2k22, w10)
#    clave       GVLK publica de esa edicion. NO es una licencia: es la clave
#                generica que Microsoft publica para instalar medios de
#                volumen; el instalador la exige y sin ella se planta con
#                "Windows cannot read the <ProductKey> setting" (un
#                <ProductKey> vacio no sirve). La activacion real corre por
#                cuenta del dueno de la VM.
#    rama        `client` o `server`. Si no se pasa, se deduce del dir-drivers
#                (w10/w11 -> client; 2k19/2k22/2k25 -> server) y se avisa.
#                Es el mismo dato que `os_templates.windows_branch` en la base.
#
#  POR QUE LA RAMA ES UN PARAMETRO Y NO ALGO QUE EL OPERADOR RECUERDA. Las dos
#  ramas necesitan answer files distintos, y confundirlas ya rompio una plantilla
#  en produccion: `SkipMachineOOBE`/`SkipUserOOBE` estan deprecados y en la rama
#  CLIENTE hacen que OOBE termine SIN procesar <FirstLogonCommands>, o sea que
#  setup.ps1 no corre y la imagen sale a medio armar. Ahora lo decide el script.
# ============================================================================
set -euo pipefail

SLUG="$1"; WIM_INDEX="$2"; VIRTIO_VER="$3"; PRODUCT_KEY="$4"; BRANCH="${5:-}"

if [ -z "$BRANCH" ]; then
  case "$VIRTIO_VER" in
    w10|w11) BRANCH=client ;;
    *)       BRANCH=server ;;
  esac
  echo "[info] rama no indicada; deducida de '$VIRTIO_VER': $BRANCH" >&2
fi
[ "$BRANCH" = client ] || [ "$BRANCH" = server ] || { echo "rama invalida: '$BRANCH' (client|server)" >&2; exit 1; }

# Cruce rama <-> drivers. Es la clase de error que ya rompio una plantilla: los
# parametros son cuatro numeros y siglas sueltas, y equivocarse no da ningun
# sintoma hasta que la imagen esta construida horas despues.
case "$VIRTIO_VER:$BRANCH" in
  w10:client|w11:client|2k19:server|2k22:server|2k25:server) ;;
  *) echo "ERROR: drivers virtio '$VIRTIO_VER' no corresponden a la rama '$BRANCH'." >&2
     echo "       client -> w10, w11    |    server -> 2k19, 2k22, 2k25" >&2
     exit 1 ;;
esac
# Directorio de TRABAJO: ahi van los artefactos grandes (qcow2, ISOs), que no
# se versionan. Sobrescribible por si el disco de imagenes esta en otro lado.
BUILD="${CIBERCP_BUILD_DIR:-/var/lib/libvirt/build}"
# El payload SI esta versionado, y vive al lado de este script. La excepcion es
# el MSI de cloudbase-init (62 MB): lo baja templates/fetch-payload.sh.
PAYLOAD="${CIBERCP_PAYLOAD_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/payload" && pwd)}"
OUT="$BUILD/$SLUG"
# Password solo del build: sysprep /generalize la borra y el panel inyecta la
# definitiva por cloudbase-init en cada clon.
BUILD_PASS='VpscpBuild!2026'

mkdir -p "$OUT"

# Las letras de unidad en WinPE dependen del orden de deteccion de los cdrom;
# se declaran todas las combinaciones plausibles y WinPE ignora las que no
# existen. Sin viostor la instalacion no ve el disco virtio y se planta.
driver_paths() {
  local n=1
  for letter in D E F G; do
    for drv in viostor NetKVM vioscsi Balloon vioserial; do
      printf '          <PathAndCredentials wcm:action="add" wcm:keyValue="%d"><Path>%s:\\%s\\%s\\amd64</Path></PathAndCredentials>\n' \
        "$n" "$letter" "$drv" "$VIRTIO_VER"
      n=$((n+1))
    done
  done
}

cat > "$OUT/autounattend.xml" <<XMLEOF
<?xml version="1.0" encoding="utf-8"?>
<!--
  CIBERCP - instalacion desatendida de la plantilla Windows "$SLUG".
  Generado por make-unattend.sh; no editar a mano.

  Rama: $BRANCH   (drivers virtio: $VIRTIO_VER, indice WIM: $WIM_INDEX)

  Queda escrito aca para poder auditar una imagen ya construida: es el dato que
  explica por que este archivo NO lleva SkipMachineOOBE/SkipUserOOBE.
-->
<unattend xmlns="urn:schemas-microsoft-com:unattend" xmlns:wcm="http://schemas.microsoft.com/WMIConfig/2002/State">

  <settings pass="windowsPE">
    <component name="Microsoft-Windows-International-Core-WinPE" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <SetupUILanguage><UILanguage>en-US</UILanguage></SetupUILanguage>
      <InputLocale>0409:00000409</InputLocale>
      <SystemLocale>en-US</SystemLocale>
      <UILanguage>en-US</UILanguage>
      <UserLocale>en-US</UserLocale>
    </component>

    <!-- Drivers virtio cargados en WinPE: sin viostor el instalador no
         encuentra el disco vda y se queda en "no drives found". -->
    <component name="Microsoft-Windows-PnpCustomizationsWinPE" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <DriverPaths>
$(driver_paths)
      </DriverPaths>
    </component>

    <component name="Microsoft-Windows-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <!-- El dominio arranca en BIOS legacy (pc-q35 sin loader UEFI) -> MBR,
           una sola particion primaria activa que ocupa todo el disco.

           OJO: pedir una sola NO da una sola. Windows Setup arma tres igual ---
           Sistema, C:, y una de RECUPERACION que pone DETRAS de C: --- y eso no
           se puede evitar desde aca. Esa tercera le tapa el paso a C: cuando el
           clon se crea mas grande que la plantilla, asi que se saca despues de
           armar la imagen con `templates/sin-recuperacion.sh`. -->
      <DiskConfiguration>
        <WillShowUI>OnError</WillShowUI>
        <Disk wcm:action="add">
          <DiskID>0</DiskID>
          <WillWipeDisk>true</WillWipeDisk>
          <CreatePartitions>
            <CreatePartition wcm:action="add">
              <Order>1</Order>
              <Type>Primary</Type>
              <Extend>true</Extend>
            </CreatePartition>
          </CreatePartitions>
          <ModifyPartitions>
            <ModifyPartition wcm:action="add">
              <Order>1</Order>
              <PartitionID>1</PartitionID>
              <Label>System</Label>
              <Format>NTFS</Format>
              <Active>true</Active>
              <Letter>C</Letter>
            </ModifyPartition>
          </ModifyPartitions>
        </Disk>
      </DiskConfiguration>

      <ImageInstall>
        <OSImage>
          <InstallFrom>
            <MetaData wcm:action="add">
              <Key>/IMAGE/INDEX</Key>
              <Value>$WIM_INDEX</Value>
            </MetaData>
          </InstallFrom>
          <InstallTo>
            <DiskID>0</DiskID>
            <PartitionID>1</PartitionID>
          </InstallTo>
          <WillShowUI>OnError</WillShowUI>
        </OSImage>
      </ImageInstall>

      <UserData>
        <AcceptEula>true</AcceptEula>
        <FullName>CIBERCP</FullName>
        <Organization>CIBERCP</Organization>
        <!-- GVLK publica de la edicion elegida en /IMAGE/INDEX. Es obligatoria
             aunque el medio sea de volumen: sin <Key> el instalador aborta. -->
        <ProductKey>
          <Key>$PRODUCT_KEY</Key>
          <WillShowUI>Never</WillShowUI>
        </ProductKey>
      </UserData>
    </component>
  </settings>

  <settings pass="specialize">
    <!-- Copia el disparador de la post-instalacion al disco de destino, para que
         Windows lo ejecute como SYSTEM al terminar el setup.
         Es el camino PRINCIPAL, no un respaldo: en la rama cliente los
         <FirstLogonCommands> quedan registrados y no se ejecutan nunca
         (comprobado el 2026-08-09 en win10ltsc; el log de OOBE muestra
         "Set command" y despues "UserOOBEController::Exit()" sin correrlo), asi
         que sin esto la imagen sale a medio armar y hay que terminarla a mano con
         type-into-vm.sh. Los dos caminos conviven y setup.ps1 tiene guardia de
         reentrada.
         La letra del cdrom no es estable, por eso el bucle sobre D..I.
         (Ojo al editar este bloque: el heredoc va SIN comillas, asi que un
         acento grave adentro abre una sustitucion de comandos y bash intenta
         ejecutar lo que sigue.) -->
    <component name="Microsoft-Windows-Deployment" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <RunSynchronous>
        <RunSynchronousCommand wcm:action="add">
          <Order>1</Order>
          <Description>CIBERCP: instalar SetupComplete.cmd</Description>
          <Path>cmd.exe /c md C:\Windows\Setup\Scripts</Path>
          <WillReboot>Never</WillReboot>
        </RunSynchronousCommand>
        <RunSynchronousCommand wcm:action="add">
          <Order>2</Order>
          <Description>CIBERCP: copiar SetupComplete.cmd desde el payload</Description>
          <Path>cmd.exe /c for %d in (D E F G H I) do @if exist %d:\payload\CIBERCP_PAYLOAD copy /y %d:\payload\SetupComplete.cmd C:\Windows\Setup\Scripts\SetupComplete.cmd</Path>
          <WillReboot>Never</WillReboot>
        </RunSynchronousCommand>
      </RunSynchronous>
    </component>
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <ComputerName>CIBERCP-TMPL</ComputerName>
      <TimeZone>Argentina Standard Time</TimeZone>
    </component>
    <component name="Microsoft-Windows-TerminalServices-LocalSessionManager" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <fDenyTSConnections>false</fDenyTSConnections>
    </component>
    <component name="Microsoft-Windows-TerminalServices-RDP-WinStationExtensions" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <UserAuthentication>1</UserAuthentication>
      <SecurityLayer>1</SecurityLayer>
    </component>
    <component name="Networking-MPSSVC-Svc" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <FirewallGroups>
        <FirewallGroup wcm:action="add" wcm:keyValue="RemoteDesktop">
          <Active>true</Active>
          <Group>@FirewallAPI.dll,-28752</Group>
          <Profile>all</Profile>
        </FirewallGroup>
      </FirewallGroups>
    </component>
  </settings>

  <settings pass="oobeSystem">
    <!-- Los locales van TAMBIEN aca, no solo en windowsPE, y no es redundante:
         es lo que hace que OOBE se saltee las paginas de region y de teclado.
         Ningun Hide*Page de abajo las cubre, y en la rama CLIENTE de Windows eso
         deja el build clavado en "Let's start with region. Is this right?"
         esperando un clic que nunca llega. Verificado el 2026-08-09: sin esto, el
         build de win10ltsc se para ahi.
         Es la via soportada para lo que antes se intentaba con SkipMachineOOBE y
         SkipUserOOBE, que estan deprecados y ademas hacen que OOBE termine sin
         procesar los FirstLogonCommands (o sea, sin ejecutar setup.ps1). -->
    <component name="Microsoft-Windows-International-Core" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <InputLocale>0409:00000409</InputLocale>
      <SystemLocale>en-US</SystemLocale>
      <UILanguage>en-US</UILanguage>
      <UserLocale>en-US</UserLocale>
    </component>
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <UserAccounts>
        <AdministratorPassword>
          <Value>$BUILD_PASS</Value>
          <PlainText>true</PlainText>
        </AdministratorPassword>
      </UserAccounts>
      <!-- Un solo autologon: alcanza para disparar setup.ps1, que termina en
           sysprep /shutdown. -->
      <AutoLogon>
        <Password>
          <Value>$BUILD_PASS</Value>
          <PlainText>true</PlainText>
        </Password>
        <Enabled>true</Enabled>
        <Username>Administrator</Username>
        <LogonCount>1</LogonCount>
      </AutoLogon>
      <OOBE>
        <HideEULAPage>true</HideEULAPage>
        <HideLocalAccountScreen>true</HideLocalAccountScreen>
        <HideOEMRegistrationScreen>true</HideOEMRegistrationScreen>
        <HideOnlineAccountScreens>true</HideOnlineAccountScreens>
        <HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE>
        <NetworkLocation>Work</NetworkLocation>
        <ProtectYourPC>3</ProtectYourPC>
        <!-- SkipMachineOOBE/SkipUserOOBE quedan AFUERA a proposito: Microsoft
             los tiene deprecados y en Windows 10 client hacen que OOBE termine
             sin procesar <FirstLogonCommands>. Eso fue exactamente lo que paso
             en el primer build de win10ltsc: el sistema instalo bien y llego al
             escritorio, pero setup.ps1 nunca se ejecuto y hubo que dispararlo a
             mano.
             OJO: los Hide*Page de arriba NO alcanzan por si solos. Ninguno de
             ellos cubre la pagina de REGION ni la de TECLADO, y sin cubrirlas el
             build de la rama cliente se queda esperando en "Let's start with
             region. Is this right?" (comprobado el 2026-08-09). Lo que las saltea
             es el componente Microsoft-Windows-International-Core declarado
             arriba, en este mismo pase: con los locales ya respondidos, OOBE no
             pregunta. -->
      </OOBE>
      <FirstLogonCommands>
        <SynchronousCommand wcm:action="add">
          <Order>1</Order>
          <Description>CIBERCP post-install</Description>
          <CommandLine>powershell.exe -ExecutionPolicy Bypass -NoProfile -Command "\$p = (Get-PSDrive -PSProvider FileSystem | ForEach-Object { Join-Path \$_.Root 'payload\setup.ps1' } | Where-Object { Test-Path \$_ } | Select-Object -First 1); if (\$p) { &amp; \$p } else { Write-Host 'PAYLOAD NO ENCONTRADO'; Start-Sleep 86400 }"</CommandLine>
          <RequiresUserInput>false</RequiresUserInput>
        </SynchronousCommand>
      </FirstLogonCommands>
    </component>
  </settings>

</unattend>
XMLEOF

# Validar el XML ANTES de empaquetarlo. Windows Setup rechaza un answer file mal
# formado en silencio -- se queda esperando en la primera pantalla-- y para
# enterarse hay que arrancar la VM y mirarla por la consola, media hora despues.
# El caso que motivo esto: un comentario con `--` adentro, que en XML es ilegal y
# en el resto de este repo es el estilo normal de escribir.
if command -v xmllint >/dev/null 2>&1; then
  xmllint --noout "$OUT/autounattend.xml" || {
    echo "ERROR: autounattend.xml no es XML valido; no se genera el ISO." >&2
    exit 1
  }
else
  echo "[aviso] xmllint no esta instalado: se empaqueta el answer file sin validar" >&2
fi

# El ISO de respuestas lleva autounattend.xml en la raiz (donde lo busca el
# instalador) y el payload en su subcarpeta, con el marcador que usa setup.ps1
# para ubicarse sin depender de la letra de unidad.
STAGE=$(mktemp -d)
cp "$OUT/autounattend.xml" "$STAGE/autounattend.xml"
mkdir -p "$STAGE/payload"
cp "$PAYLOAD/setup.ps1"                      "$STAGE/payload/"
cp "$PAYLOAD/SetupComplete.cmd"              "$STAGE/payload/"
cp "$PAYLOAD/cloudbase-init.conf"            "$STAGE/payload/"
cp "$PAYLOAD/cloudbase-init-unattend.conf"   "$STAGE/payload/"
cp "$PAYLOAD/CloudbaseInitSetup_x64.msi"     "$STAGE/payload/"
touch "$STAGE/payload/CIBERCP_PAYLOAD"

genisoimage -quiet -J -r -V CIBERCPUNATT -o "$OUT/unattend.iso" "$STAGE"
rm -rf "$STAGE"

echo "[ok] $OUT/unattend.iso  (wim index=$WIM_INDEX, virtio=$VIRTIO_VER)"
