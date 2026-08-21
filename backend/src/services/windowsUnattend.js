'use strict'

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const config = require('../config')
const { ApiError } = require('../utils/errors')

const exec = promisify(execFile)

/**
 * Instalacion desatendida de Windows, hecha desde el panel.
 *
 * ------------------------------------------------------------------------
 * QUE ES Y QUE NO ES
 * ------------------------------------------------------------------------
 *
 * Esto genera el `autounattend.xml` para que Windows se instale SOLO. Es
 * comodidad: ahorra cuarenta minutos de clics, una vez por plantilla. Lo que
 * hace que una plantilla SIRVA es otra cosa -- que el clon reciba IP y
 * contraseña--, y de eso se ocupa `templateKit` / `payload/setup.ps1`.
 *
 * Es el porte de `templates/make-unattend.sh`, que sigue existiendo como camino
 * de rescate cuando el backend no esta. El answer file que sale de aca tiene que
 * ser EQUIVALENTE al del script: cada cosa rara que tiene esta ahi porque algo
 * se rompio antes, y los comentarios de abajo son ese registro.
 *
 * ------------------------------------------------------------------------
 * QUE MEJORA RESPECTO DEL SCRIPT
 * ------------------------------------------------------------------------
 *
 * El script recibe cuatro argumentos sueltos -- indice del WIM, carpeta de
 * drivers, clave, rama-- y equivocarse en cualquiera no da ningun sintoma hasta
 * que la imagen esta construida horas despues. Aca los cuatro se DEDUCEN de la
 * edicion elegida, porque `wimlib-imagex info` ya los dice:
 *
 *   - `Installation Type: Client|Server|Server Core` es la RAMA, sin heuristica.
 *     El script la adivinaba a partir del nombre de la carpeta de drivers.
 *   - `Major/Minor Version` y `Build` dan la carpeta de drivers virtio, que
 *     ademas se VALIDA contra las que el ISO de virtio realmente trae.
 *   - `Edition ID` da la clave GVLK. Es el dato correcto y no el nombre del ISO:
 *     el medio de LTSC se llama `..._iot_enterprise_...` pero con el indice 1
 *     instala `EnterpriseS`, que lleva otra clave (ver `docs/plantillas.md`).
 */

// --------------------------------------------------------------------------
// Lectura del ISO (con E/S)
// --------------------------------------------------------------------------

/**
 * Monta un ISO de solo lectura, hace algo adentro y lo desmonta pase lo que pase.
 *
 * Montaje loop y no `guestfish`: para llegar al `install.wim` habria que
 * DESCARGARLO del ISO -- son 4 GB-- antes de poder pasarselo a `wimlib-imagex`,
 * que necesita el archivo. El montaje lo deja leerlo en su lugar.
 */
async function conIsoMontado (isoPath, fn) {
  const punto = await fs.mkdtemp(path.join(os.tmpdir(), 'cibercp-iso-'))
  try {
    await exec('mount', ['-o', 'loop,ro', isoPath, punto], { timeout: 60_000 })
  } catch (err) {
    await fs.rmdir(punto).catch(() => {})
    throw ApiError.badRequest(`No se pudo montar el ISO: ${String(err.stderr || err.message).trim()}`)
  }
  try {
    return await fn(punto)
  } finally {
    await exec('umount', [punto]).catch(() => {})
    await fs.rmdir(punto).catch(() => {})
  }
}

/**
 * Las ediciones que trae un ISO de instalacion de Windows.
 *
 * Se prueban los dos nombres: los medios de volumen traen `install.wim` y los de
 * consumidor `install.esd`. `wimlib-imagex` lee los dos.
 */
async function edicionesDeIso (isoPath) {
  return conIsoMontado(isoPath, async (punto) => {
    for (const nombre of ['install.wim', 'install.esd']) {
      const candidato = path.join(punto, 'sources', nombre)
      if (!await fs.access(candidato).then(() => true).catch(() => false)) continue
      const { stdout } = await exec('wimlib-imagex', ['info', candidato],
        { timeout: 300_000, maxBuffer: 8 * 1024 * 1024 })
      return parsearImagenes(stdout)
    }
    throw ApiError.badRequest('El ISO no tiene sources/install.wim ni sources/install.esd: no parece un medio de instalación de Windows')
  })
}

/** Las carpetas de version que el ISO de virtio realmente trae (`viostor/2k22`, `viostor/w10`...). */
async function carpetasVirtioDisponibles (virtioIsoPath) {
  return conIsoMontado(virtioIsoPath, async (punto) => {
    const entradas = await fs.readdir(path.join(punto, 'viostor')).catch(() => [])
    return entradas.map((e) => e.trim()).filter(Boolean)
  })
}

// --------------------------------------------------------------------------
// Parseo y deducciones (puro)
// --------------------------------------------------------------------------

const CAMPOS = {
  Index: 'index',
  Name: 'name',
  'Display Name': 'displayName',
  'Edition ID': 'editionId',
  'Installation Type': 'installationType',
  'Major Version': 'majorVersion',
  'Minor Version': 'minorVersion',
  Build: 'build'
}

/**
 * Traduce la salida de `wimlib-imagex info` al vocabulario del panel.
 *
 * Se parsea a mano y no con una libreria por lo mismo que `osInspect`: es una
 * lista de `Clave: valor` alineada por columnas, y no se justifica una
 * dependencia para leer ocho campos planos.
 *
 * El bloque de cabecera («WIM Information») trae claves que se pisan con las de
 * las imagenes -- `Size`, `Version`--, asi que cada `Index:` ABRE una imagen
 * nueva y lo anterior se descarta.
 */
function parsearImagenes (salida) {
  const imagenes = []
  let actual = null
  for (const linea of String(salida).split('\n')) {
    const m = linea.match(/^([A-Za-z][A-Za-z ]*?):\s{2,}(.*)$/)
    if (!m) continue
    const [, clave, valor] = m
    if (clave === 'Index') {
      actual = { index: Number(valor.trim()) }
      imagenes.push(actual)
      continue
    }
    if (!actual) continue
    const campo = CAMPOS[clave]
    if (!campo) continue
    const limpio = valor.trim()
    actual[campo] = ['majorVersion', 'minorVersion', 'build'].includes(campo) ? Number(limpio) : limpio
  }
  return imagenes.filter((i) => Number.isInteger(i.index) && i.name)
}

/**
 * Rama de Windows. Sale de `Installation Type` y no de adivinar por el nombre.
 *
 * «Server Core» es rama SERVER: es el mismo sistema sin escritorio. Tratarlo
 * como cliente le pondria el answer file equivocado.
 */
function ramaDe (imagen) {
  return /server/i.test(imagen.installationType || imagen.name || '') ? 'server' : 'client'
}

/**
 * Carpeta de drivers virtio para una edicion.
 *
 * Windows 11 declara `Major Version: 10` igual que Windows 10 -- no es un error
 * de lectura, es lo que reporta--, asi que lo unico que los separa es el build:
 * 22000 es el corte.
 */
const SERVER_POR_BUILD = [
  { build: 26100, carpeta: '2k25' },
  { build: 20348, carpeta: '2k22' },
  { build: 17763, carpeta: '2k19' },
  { build: 14393, carpeta: '2k16' }
]

function carpetaVirtio (imagen) {
  const rama = ramaDe(imagen)
  const mayor = imagen.majorVersion
  const menor = imagen.minorVersion
  const build = imagen.build || 0

  if (mayor === 10) {
    if (rama === 'client') return build >= 22000 ? 'w11' : 'w10'
    const match = SERVER_POR_BUILD.find((s) => build >= s.build)
    return match ? match.carpeta : '2k16'
  }
  if (mayor === 6) {
    if (rama === 'client') return { 1: 'w7', 2: 'w8', 3: 'w8.1' }[menor] || null
    return { 0: '2k8', 1: '2k8R2', 2: '2k12', 3: '2k12R2' }[menor] || null
  }
  return null
}

/**
 * Claves GVLK publicas, por carpeta de version y `Edition ID`.
 *
 * NO SON LICENCIAS: son las claves genericas que Microsoft publica para instalar
 * medios de volumen. El instalador EXIGE un `<ProductKey>` -- uno vacio lo hace
 * abortar con «Windows cannot read the ProductKey setting»-- y la activacion
 * real corre por cuenta del dueño de la VM.
 *
 * La clave va con la EDICION, no con el nombre del ISO. Es el error que
 * `docs/plantillas.md` documenta: el medio de LTSC se llama
 * `..._iot_enterprise_...` pero con el indice 1 instala `EnterpriseS`.
 *
 * Lo que no esta en la tabla NO se inventa: se devuelve `null` y la pantalla
 * pide que la peguen a mano. Una clave equivocada hace abortar el instalador con
 * un error que no apunta a la clave.
 */
const GVLK = {
  '2k12R2:serverstandard': 'D2N9P-3P6X9-2R39C-7RTCD-MDVJX',
  '2k12R2:serverdatacenter': 'W3GGN-FT8W3-Y4M27-J84CP-Q3VJ9',
  '2k16:serverstandard': 'WC2BQ-8NRM3-FDDYY-2BFGV-KHKQY',
  '2k16:serverdatacenter': 'CB7KF-BWN84-R7R2Y-793K2-8XDDG',
  '2k19:serverstandard': 'N69G4-B89J2-4G8F4-WWYCC-J464C',
  '2k19:serverdatacenter': 'WMDGN-G9PQG-XVVXX-R3X43-63DFG',
  '2k22:serverstandard': 'VDYBN-27WPP-V4HQT-9VMD4-VMK7H',
  '2k22:serverdatacenter': 'WX4NM-KYWYW-QJJR4-XV3QB-6VM33',
  'w10:enterprises': 'M7XTQ-FN8P6-TTKYV-9D4CC-J462D',
  'w10:enterprise': 'NPPR9-FWDCX-D2C8J-H872K-2YT43',
  'w10:professional': 'W269N-WFGWX-YVC9B-4J6C9-T83GX',
  'w11:enterprise': 'NPPR9-FWDCX-D2C8J-H872K-2YT43',
  'w11:professional': 'W269N-WFGWX-YVC9B-4J6C9-T83GX'
}

function gvlkDe (imagen) {
  const carpeta = carpetaVirtio(imagen)
  if (!carpeta || !imagen.editionId) return null
  return GVLK[`${carpeta}:${imagen.editionId.toLowerCase()}`] || null
}

/**
 * El cruce que ya rompio una plantilla en produccion.
 *
 * Esta escrito en `make-unattend.sh`: las dos ramas necesitan answer files
 * distintos, y confundirlas dejo una imagen a medio armar. Aca la rama y la
 * carpeta salen las dos del MISMO dato -- la edicion elegida--, asi que el cruce
 * no deberia poder fallar; la comprobacion queda igual porque el dia que alguien
 * toque `carpetaVirtio` este es el test que se lo avisa.
 */
const CARPETAS_CLIENTE = ['w7', 'w8', 'w8.1', 'w10', 'w11']

function assertCruceValido (carpeta, rama) {
  const esDeCliente = CARPETAS_CLIENTE.includes(carpeta)
  if (esDeCliente !== (rama === 'client')) {
    throw new Error(`Los drivers virtio "${carpeta}" no corresponden a la rama "${rama}"`)
  }
}

/** Resume una edicion para la pantalla, con todo ya deducido. */
function describirEdicion (imagen, carpetasDisponibles = null) {
  const carpeta = carpetaVirtio(imagen)
  const disponible = !carpetasDisponibles || (carpeta != null && carpetasDisponibles.includes(carpeta))
  return {
    index: imagen.index,
    name: imagen.displayName || imagen.name,
    edition_id: imagen.editionId || null,
    rama: ramaDe(imagen),
    build: imagen.build || null,
    virtio_dir: carpeta,
    virtio_disponible: disponible,
    gvlk: gvlkDe(imagen),
    // Windows Setup no reporta progreso hacia afuera, asi que un answer file
    // rechazado se ve como una VM detenida en la primera pantalla media hora
    // despues. Lo que se puede hacer es avisar antes.
    probado: imagen.majorVersion === 10
  }
}

// --------------------------------------------------------------------------
// El answer file (puro)
// --------------------------------------------------------------------------

function escaparXml (texto) {
  return String(texto).replace(/[<>&'"]/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c])
}

/**
 * Contraseña que vive SOLO durante el armado: `sysprep /generalize` la borra y
 * el panel inyecta la definitiva en cada clon. Sale del script tal cual.
 */
const BUILD_PASS = 'VpscpBuild!2026'

/**
 * Las rutas de drivers que se le declaran a WinPE.
 *
 * Se declaran TODAS las combinaciones plausibles y WinPE ignora las que no
 * existen: las letras de unidad dependen del orden en que detecto los cdrom, y
 * sin `viostor` el instalador no ve el disco virtio y se planta en «no drives
 * found».
 */
function rutasDeDrivers (carpetaVirtio) {
  const lineas = []
  let n = 1
  for (const letra of ['D', 'E', 'F', 'G']) {
    for (const drv of ['viostor', 'NetKVM', 'vioscsi', 'Balloon', 'vioserial']) {
      lineas.push(`          <PathAndCredentials wcm:action="add" wcm:keyValue="${n}"><Path>${letra}:\\${drv}\\${escaparXml(carpetaVirtio)}\\amd64</Path></PathAndCredentials>`)
      n++
    }
  }
  return lineas.join('\n')
}

/**
 * Genera el `autounattend.xml`. Equivalente al de `make-unattend.sh`; toda
 * diferencia esta comentada donde ocurre.
 */
function construirAutounattend ({ imagen, productKey, carpetaVirtio: carpeta, computerName = 'CIBERCP-TMPL' }) {
  const rama = ramaDe(imagen)
  assertCruceValido(carpeta, rama)

  // Los dos `Hide*` de cuenta en linea son de Windows 8 en adelante. En 6.1
  // (Windows 7 / 2008 R2) el pase `oobeSystem` RECHAZA el componente entero por
  // un elemento que su manifiesto no declara, y el sintoma es un build que se
  // planta en OOBE -- indistinguible a simple vista de los otros dos plantones
  // conocidos. El script no los condiciona porque solo apunta a 10 y 2022.
  const soportaCuentaEnLinea = (imagen.build || 0) >= 9200
  const hideCuentaEnLinea = soportaCuentaEnLinea
    ? `
        <HideLocalAccountScreen>true</HideLocalAccountScreen>
        <HideOnlineAccountScreens>true</HideOnlineAccountScreens>`
    : ''

  return `<?xml version="1.0" encoding="utf-8"?>
<!--
  CIBERCP - instalacion desatendida generada por el panel. No editar a mano.

  Edicion: ${escaparXml(imagen.displayName || imagen.name)} (indice ${imagen.index})
  Rama: ${rama}   (drivers virtio: ${escaparXml(carpeta)}, build ${imagen.build || '?'})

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

    <component name="Microsoft-Windows-PnpCustomizationsWinPE" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <DriverPaths>
${rutasDeDrivers(carpeta)}
      </DriverPaths>
    </component>

    <component name="Microsoft-Windows-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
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
              <Value>${imagen.index}</Value>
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
        <ProductKey>
          <Key>${escaparXml(productKey)}</Key>
          <WillShowUI>Never</WillShowUI>
        </ProductKey>
      </UserData>
    </component>
  </settings>

  <settings pass="specialize">
    <component name="Microsoft-Windows-Deployment" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <RunSynchronous>
        <RunSynchronousCommand wcm:action="add">
          <Order>1</Order>
          <Description>CIBERCP: instalar SetupComplete.cmd</Description>
          <Path>cmd.exe /c md C:\\Windows\\Setup\\Scripts</Path>
          <WillReboot>Never</WillReboot>
        </RunSynchronousCommand>
        <RunSynchronousCommand wcm:action="add">
          <Order>2</Order>
          <Description>CIBERCP: copiar SetupComplete.cmd desde el payload</Description>
          <Path>cmd.exe /c for %d in (D E F G H I) do @if exist %d:\\payload\\CIBERCP_PAYLOAD copy /y %d:\\payload\\SetupComplete.cmd C:\\Windows\\Setup\\Scripts\\SetupComplete.cmd</Path>
          <WillReboot>Never</WillReboot>
        </RunSynchronousCommand>
      </RunSynchronous>
    </component>
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <ComputerName>${escaparXml(computerName)}</ComputerName>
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
    <component name="Microsoft-Windows-International-Core" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <InputLocale>0409:00000409</InputLocale>
      <SystemLocale>en-US</SystemLocale>
      <UILanguage>en-US</UILanguage>
      <UserLocale>en-US</UserLocale>
    </component>
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <UserAccounts>
        <AdministratorPassword>
          <Value>${escaparXml(BUILD_PASS)}</Value>
          <PlainText>true</PlainText>
        </AdministratorPassword>
      </UserAccounts>
      <AutoLogon>
        <Password>
          <Value>${escaparXml(BUILD_PASS)}</Value>
          <PlainText>true</PlainText>
        </Password>
        <Enabled>true</Enabled>
        <Username>Administrator</Username>
        <LogonCount>1</LogonCount>
      </AutoLogon>
      <OOBE>
        <HideEULAPage>true</HideEULAPage>${hideCuentaEnLinea}
        <HideOEMRegistrationScreen>true</HideOEMRegistrationScreen>
        <HideWirelessSetupInOOBE>true</HideWirelessSetupInOOBE>
        <NetworkLocation>Work</NetworkLocation>
        <ProtectYourPC>3</ProtectYourPC>
      </OOBE>
      <FirstLogonCommands>
        <SynchronousCommand wcm:action="add">
          <Order>1</Order>
          <Description>CIBERCP post-install</Description>
          <CommandLine>powershell.exe -ExecutionPolicy Bypass -NoProfile -Command "$p = (Get-PSDrive -PSProvider FileSystem | ForEach-Object { Join-Path $_.Root 'payload\\setup.ps1' } | Where-Object { Test-Path $_ } | Select-Object -First 1); if ($p) { &amp; $p } else { Write-Host 'PAYLOAD NO ENCONTRADO'; Start-Sleep 86400 }"</CommandLine>
          <RequiresUserInput>false</RequiresUserInput>
        </SynchronousCommand>
      </FirstLogonCommands>
    </component>
  </settings>

</unattend>
`
}

module.exports = {
  edicionesDeIso,
  carpetasVirtioDisponibles,
  construirAutounattend,
  // Puras, exportadas para probarlas contra salidas reales guardadas:
  parsearImagenes,
  ramaDe,
  carpetaVirtio,
  gvlkDe,
  describirEdicion,
  assertCruceValido,
  BUILD_PASS,
  GVLK
}
