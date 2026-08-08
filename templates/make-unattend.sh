#!/bin/bash
# ============================================================================
#  Genera autounattend.xml + el ISO de respuestas para una plantilla Windows.
#
#  Uso: make-unattend.sh <slug> <indice-wim> <dir-drivers-virtio> <clave>
#    slug        nombre corto de la plantilla (win2022, win10ltsc)
#    indice-wim  indice de la edicion dentro de sources/install.wim
#    dir-drivers subcarpeta de version en el ISO virtio-win (2k22, w10)
#    clave       GVLK publica de esa edicion. NO es una licencia: es la clave
#                generica que Microsoft publica para instalar medios de
#                volumen; el instalador la exige y sin ella se planta con
#                "Windows cannot read the <ProductKey> setting" (un
#                <ProductKey> vacio no sirve). La activacion real corre por
#                cuenta del dueno de la VM.
# ============================================================================
set -euo pipefail

SLUG="$1"; WIM_INDEX="$2"; VIRTIO_VER="$3"; PRODUCT_KEY="$4"
# Directorio de TRABAJO: ahi van los artefactos grandes (qcow2, ISOs), que no
# se versionan. Sobrescribible por si el disco de imagenes esta en otro lado.
BUILD="${VPSCP_BUILD_DIR:-/var/lib/libvirt/build}"
# El payload SI esta versionado, y vive al lado de este script. La excepcion es
# el MSI de cloudbase-init (62 MB): lo baja templates/fetch-payload.sh.
PAYLOAD="${VPSCP_PAYLOAD_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/payload" && pwd)}"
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
  VPSCP - instalacion desatendida de la plantilla Windows "$SLUG".
  Generado por make-unattend.sh; no editar a mano.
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
           una sola particion primaria activa que ocupa todo el disco. -->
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
        <FullName>VPSCP</FullName>
        <Organization>VPSCP</Organization>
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
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <ComputerName>VPSCP-TMPL</ComputerName>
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
             mano. Los Hide*Page de arriba ya logran el mismo objetivo (OOBE sin
             preguntas) por la via soportada. -->
      </OOBE>
      <FirstLogonCommands>
        <SynchronousCommand wcm:action="add">
          <Order>1</Order>
          <Description>VPSCP post-install</Description>
          <CommandLine>powershell.exe -ExecutionPolicy Bypass -NoProfile -Command "\$p = (Get-PSDrive -PSProvider FileSystem | ForEach-Object { Join-Path \$_.Root 'payload\setup.ps1' } | Where-Object { Test-Path \$_ } | Select-Object -First 1); if (\$p) { &amp; \$p } else { Write-Host 'PAYLOAD NO ENCONTRADO'; Start-Sleep 86400 }"</CommandLine>
          <RequiresUserInput>false</RequiresUserInput>
        </SynchronousCommand>
      </FirstLogonCommands>
    </component>
  </settings>

</unattend>
XMLEOF

# El ISO de respuestas lleva autounattend.xml en la raiz (donde lo busca el
# instalador) y el payload en su subcarpeta, con el marcador que usa setup.ps1
# para ubicarse sin depender de la letra de unidad.
STAGE=$(mktemp -d)
cp "$OUT/autounattend.xml" "$STAGE/autounattend.xml"
mkdir -p "$STAGE/payload"
cp "$PAYLOAD/setup.ps1"                      "$STAGE/payload/"
cp "$PAYLOAD/cloudbase-init.conf"            "$STAGE/payload/"
cp "$PAYLOAD/cloudbase-init-unattend.conf"   "$STAGE/payload/"
cp "$PAYLOAD/CloudbaseInitSetup_x64.msi"     "$STAGE/payload/"
touch "$STAGE/payload/VPSCP_PAYLOAD"

genisoimage -quiet -J -r -V VPSCPUNATT -o "$OUT/unattend.iso" "$STAGE"
rm -rf "$STAGE"

echo "[ok] $OUT/unattend.iso  (wim index=$WIM_INDEX, virtio=$VIRTIO_VER)"
