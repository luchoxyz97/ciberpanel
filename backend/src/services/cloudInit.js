'use strict'

/**
 * Generacion del seed NoCloud que configura la VM en su primer arranque.
 *
 * Un solo mecanismo para las dos familias de SO: se arma un ISO con etiqueta
 * `cidata` (user-data / meta-data / network-config) y se lo adjunta como cdrom.
 * En Linux lo consume cloud-init; en Windows lo consume cloudbase-init, que en
 * las plantillas del panel viene configurado con el datasource
 * `NoCloudConfigDriveService` justamente para poder compartir esta ruta.
 *
 * La IP siempre es estatica: no hay DHCP en esta infraestructura (ver
 * cibercp.md 3.1) y el MTU se fuerza a 1400 porque el egress sale por el tunel
 * WireGuard `wg0`.
 */

const fs = require('node:fs/promises')
const path = require('node:path')
const os = require('node:os')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const config = require('../config')
const windowsNetwork = require('./windowsNetwork')
const palabrasFaciles = require('./palabrasFaciles')
const windowsAdminAccount = require('./windowsAdminAccount')

const exec = promisify(execFile)

/**
 * Las dos familias comparten generador, y eso es el arreglo, no un atajo.
 *
 * Antes eran distintas porque Windows exige tres de cuatro categorias y
 * `base64url` no las garantiza, asi que a la de Windows se le pegaba un `Vp` al
 * principio y un `#7` al final. El formato `PalabraPalabra##` cumple esa
 * politica solo -- mayuscula, minuscula y digito -- **sin relajar nada dentro de
 * la imagen dorada**, que seria un cambio invisible en un `.qcow2` que despues
 * nadie vuelve a mirar.
 *
 * Se conservan las dos funciones aunque hagan lo mismo: son dos preguntas
 * distintas ("¿que contraseña le pongo a un Linux?" / "¿y a un Windows?") y el
 * dia que Windows vuelva a pedir algo propio, el lugar donde cambiarlo ya
 * existe. Ver `services/palabrasFaciles.js` para el porque del formato y para la
 * cuenta de entropia, que esta escrita sin maquillar.
 */
function generateInitialPassword () {
  return palabrasFaciles.generarPassword()
}

function generateWindowsPassword () {
  return palabrasFaciles.generarPassword()
}

/**
 * Hashea con `openssl passwd -6` (SHA-512 crypt) via stdin, sin exponer el
 * password en argv. `execFile` no tiene opcion `input` (solo la variante
 * *Sync*): hay que escribir a `child.stdin` a mano y cerrarlo.
 */
function hashPassword (password) {
  return new Promise((resolve, reject) => {
    const child = execFile('openssl', ['passwd', '-6', '-stdin'], (err, stdout, stderr) => {
      if (err) return reject(new Error(`openssl passwd fallo: ${(stderr || err.message).trim()}`))
      resolve(stdout.trim())
    })
    child.stdin.write(password)
    child.stdin.end()
  })
}

/** Mascara decimal a partir del prefijo, para mostrarla en la UI. */
function prefixToNetmask (prefixLen) {
  const bits = Number(prefixLen)
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  return [24, 16, 8, 0].map((s) => (mask >>> s) & 0xff).join('.')
}

/** True si `gateway` cae dentro de la subred de `address/prefixLen`. */
function gatewayInSubnet (address, prefixLen, gateway) {
  const toInt = (ip) => ip.split('.').reduce((acc, o) => (acc << 8 >>> 0) + Number(o), 0) >>> 0
  const bits = Number(prefixLen)
  if (bits <= 0 || bits > 32) return false
  const mask = (0xffffffff << (32 - bits)) >>> 0
  try {
    return ((toInt(address) & mask) >>> 0) === ((toInt(gateway) & mask) >>> 0)
  } catch {
    return false
  }
}

function buildMetaData ({ instanceId, hostname }) {
  return `instance-id: ${instanceId}\nlocal-hostname: ${hostname}\n`
}

// --- Linux -------------------------------------------------------------------

/**
 * cloud-config para Linux. Instala `qemu-guest-agent` a proposito: es lo que
 * despues le permite al panel detectar el SO y leer los adaptadores de red
 * desde adentro del huesped (ver services/osDetect.js).
 */
function buildUserData ({ hostname, defaultUser = 'cibercp', sshPublicKey, passwordHash, gatewayIp = null }) {
  const lines = [
    '#cloud-config',
    `hostname: ${hostname}`,
    `fqdn: ${hostname}`,
    'preserve_hostname: false',
    'users:',
    `  - name: ${defaultUser}`,
    '    sudo: ALL=(ALL) NOPASSWD:ALL',
    '    shell: /bin/bash',
    '    lock_passwd: false'
  ]

  if (sshPublicKey) {
    lines.push('    ssh_authorized_keys:', `      - ${sshPublicKey}`)
  }
  if (passwordHash) {
    lines.push(`    passwd: '${passwordHash}'`)
  }

  lines.push(
    'chpasswd:',
    '  expire: false'
  )

  /*
    LA CONTRASEÑA VA **TAMBIEN** POR `chpasswd`, Y NO ES REDUNDANCIA.

    `users[].passwd` solo se aplica cuando cloud-init CREA la cuenta. Si el
    usuario ya existe en la imagen, el modulo de usuarios anota «User already
    exists, skipping» y no toca la contraseña --- ni avisa ---.

    Eso pasa con cualquier plantilla que se haya armado ENTRANDO a la maquina,
    que es justo lo que hay que hacer para dejar un escritorio configurado: al
    armar la de Debian con XFCE se inicio sesion como `debian`, asi que la
    cuenta viajo adentro de la imagen. En cada clon la contraseña se generaba,
    se mostraba en pantalla, y no era la de la maquina. Desde afuera se ve como
    «la clave no anda», sin un solo error en ningun log.

    `chpasswd` la aplica exista o no la cuenta, que es lo que hace que esto
    funcione para las dos clases de plantilla.

    Y de paso ROOT. Es el equivalente de la cuenta de Administrador de las
    plantillas Windows: la del usuario ya tiene `sudo NOPASSWD`, pero sin
    contraseña de root un `su -` no entra y la sesion grafica de root tampoco.
    No abre nada hacia afuera: el `PermitRootLogin` de sshd sigue como venga en
    la imagen --- en Debian, `prohibit-password` ---, asi que root no entra por
    SSH con contraseña.
  */
  if (passwordHash) {
    lines.push(
      '  users:',
      `    - name: ${defaultUser}`,
      `      password: '${passwordHash}'`,
      '      type: hash',
      '    - name: root',
      `      password: '${passwordHash}'`,
      '      type: hash'
    )
  }

  /*
    LA RUTA POR DEFECTO, GARANTIZADA. ES UNA RED DE SEGURIDAD, NO LA VIA PRINCIPAL.

    La via principal es `network-config` (ver `buildNetworkConfig`), y en Debian
    y Ubuntu alcanza. Fuera de ahi no: `on-link` se pierde al bajar de v2 a v1 y
    el demonio de red descarta un gateway que no esta en ninguna subred suya. En
    Arch se midio exactamente eso --- `ip route` vacio, y `sshd` esperando para
    siempre a `network-online.target` ---.

    `bootcmd` corre en CADA arranque y despues de que la red ya se aplico, asi
    que llega justo cuando se puede saber si falto. Y solo hace algo si falto:
    con una ruta por defecto puesta no toca nada.

    Se agrega primero la de ENLACE al gateway --- sin ella el kernel rechaza la
    default con «Nexthop has invalid gateway», porque la direccion es /32 --- y
    despues la default `onlink`. La placa se busca por la direccion configurada
    y no por nombre: `eth0` es lo que pide el `set-name`, pero si algo lo cambia
    esto tiene que seguir andando.

    Termina en `|| true` a proposito: un `bootcmd` que falla deja a cloud-init
    en estado degradado, y esto es una red de seguridad --- que no encuentre nada
    que arreglar no es un error.
  */
  if (gatewayIp) {
    lines.push(
      'bootcmd:',
      // SIN UNA SOLA COMILLA ADENTRO, y no es estilo: esto viaja como escalar
      // entre comillas dobles de YAML, asi que cada comilla habria que
      // escaparla dos veces --- una para YAML y otra para el shell --- y ese es
      // el tipo de linea que se rompe al tocarla. `set --` reemplaza al `awk` y
      // `case` reemplaza al `test -n`, que eran los dos que las pedian.
      `  - [ sh, -c, "ip -4 route show default | grep -q . || { set -- $(ip -o -4 addr show scope global | head -1); case $2 in ?*) ip route replace ${gatewayIp} dev $2 scope link; ip route replace default via ${gatewayIp} dev $2 onlink;; esac; }; true" ]`
    )
  }

  lines.push(
    `ssh_pwauth: ${passwordHash ? 'true' : 'false'}`,
    'packages:',
    '  - qemu-guest-agent',
    'package_update: false',
    'runcmd:',
    // El agente es la via out-of-band que usa el panel; que arranque solo y
    // sobreviva reinicios.
    '  - [ systemctl, enable, --now, qemu-guest-agent ]',
    'growpart:',
    '  mode: auto',
    "  devices: ['/']",
    'resize_rootfs: true'
  )

  return lines.join('\n') + '\n'
}

/**
 * network-config v2 (NoCloud). El match es por MAC y no por nombre: el panel
 * genera la MAC, asi que es el unico identificador estable entre distros (los
 * nombres predecibles cambian segun el bus).
 *
 * La ruta default va como `routes:` con `on-link`, NO como `gateway4`. Con una
 * IP publica /32 el gateway (10.0.0.3) queda fuera de la subred del huesped, y
 * sin `on-link: true` netplan/systemd-networkd no puede instalar la ruta y la
 * VM arranca sin salida a internet. `gateway4` ademas esta deprecado.
 *
 * ------------------------------------------------------------------------
 * `to: 0.0.0.0/0` Y NO `to: default`, QUE ES LO MISMO PARA NETPLAN Y NO PARA
 * CLOUD-INIT
 * ------------------------------------------------------------------------
 *
 * Decia `to: default`, que es la forma que documenta netplan y que funciona
 * perfecto en Debian y en Ubuntu. Pero netplan es solo UNO de los cinco
 * renderizadores que cloud-init puede elegir, y los demas no leen el YAML con
 * netplan: lo parsean ellos.
 *
 * En AlmaLinux --- donde el elegido es `network-manager` --- ese parser hace:
 *
 *     network_state.py[ERROR]: Address default is not a valid ip network
 *     ValueError: Address default is not a valid ip address
 *     main.py[ERROR]: failed stage init-local
 *
 * Y «failed stage init-local» no es «se quedo sin ruta»: es que cloud-init se
 * cayo ENTERO en su primera etapa. La VM arranca sin direccion, sin usuario,
 * sin contrasena y sin llave --- o sea, una maquina a la que no se puede entrar
 * por ningun lado ---. Se vio armando la plantilla de AlmaLinux; el mismo
 * agujero estaba para Rocky, que ya figuraba en el seed del catalogo.
 *
 * `0.0.0.0/0` significa exactamente lo mismo, lo entienden los cinco
 * renderizadores, y netplan lo acepta igual.
 *
 * ------------------------------------------------------------------------
 * `on-link` TAMPOCO ES UNIVERSAL, Y POR ESO HAY UNA RED DE SEGURIDAD
 * ------------------------------------------------------------------------
 *
 * `on-link` lo entiende netplan y NADIE MAS. Se leyo el codigo de los otros
 * renderizadores, en las versiones que traen las imagenes cloud de hoy:
 *
 *   - `networkd.py` (cloud-init 26.2, Arch): la marca `GatewayOnLink=yes` la
 *     agrega `parse_subnets` SOLO para el `gateway` a nivel de subred. Las
 *     entradas de `routes:` pasan por `parse_routes`, cuyo mapa de claves es
 *     {gateway, network, metric, table} --- `on-link` se descarta en silencio.
 *   - `network_manager.py` (cloud-init 26.2, AlmaLinux 10): no menciona
 *     `on-link` en ninguna linea.
 *   - `network_state.py`, por donde pasan todos: al bajar de v2 a v1 se queda
 *     con {to, via, metric, mtu, table}. Lo demas se pierde ahi.
 *
 * O sea que fuera de Debian y Ubuntu la ruta por defecto se escribe sin la
 * marca, y el demonio de red se niega a instalar un gateway que no esta en
 * ninguna subred suya. Resultado: VM sin salida a internet, y en Arch ademas
 * sin SSH --- `sshd` espera a `network-online.target`, que no llega nunca ---.
 *
 * Se probo declarar primero una ruta de ENLACE al gateway (`to: <gw>/32` sin
 * `via`), que arregla Arch y AlmaLinux 10. Y rompe AlmaLinux 9: su cloud-init
 * 24.4 usa el renderizador `sysconfig`, cuyo `_render_subnet_routes` hace
 * `route["gateway"]` sin preguntar --- `KeyError: 'gateway'`, «failed stage
 * init-local», VM sin nada ---. Una ruta sin gateway es sintaxis valida de
 * netplan y ese renderizador no la contempla.
 *
 * Asi que la ruta declarativa queda como estaba --- la que Debian y Ubuntu
 * entienden --- y la garantia se pone en `bootcmd`: ver `buildUserData`. Un
 * comando que corre en CADA arranque, despues de que la red ya se configuro, y
 * que solo hace algo si no quedo ninguna ruta por defecto.
 */
function buildNetworkConfig ({
  ipAddress, prefixLen, gatewayIp, macAddress,
  mtu = config.infra.mtu, dnsServers = config.infra.dnsServers
}) {
  const lines = [
    'version: 2',
    'ethernets:',
    '  eth0:'
  ]

  if (macAddress) {
    lines.push('    match:', `      macaddress: ${macAddress}`, '    set-name: eth0')
  }

  lines.push(
    '    dhcp4: false',
    '    dhcp6: false',
    `    mtu: ${mtu}`,
    '    addresses:',
    `      - ${ipAddress}/${prefixLen}`
  )

  if (gatewayIp) {
    const onLink = !gatewayInSubnet(ipAddress, prefixLen, gatewayIp)
    lines.push('    routes:', '      - to: 0.0.0.0/0', `        via: ${gatewayIp}`)
    if (onLink) lines.push('        on-link: true')
  }

  lines.push('    nameservers:', `      addresses: [${dnsServers.join(', ')}]`)

  return lines.join('\n') + '\n'
}

// --- Windows -----------------------------------------------------------------

/**
 * user-data para Windows: un script PowerShell que ejecuta cloudbase-init.
 *
 * Este script es el UNICO responsable de la red en Windows. A las VMs Windows
 * se les manda el seed **sin** `network-config` a proposito (ver
 * vmProvisioning.buildSeed), porque el `NetworkConfigPlugin` de cloudbase-init
 * no puede configurar este esquema de direccionamiento: llama a
 * `MSFT_NetIPAddress.create(..., DefaultGateway=...)` y Windows lo rechaza con
 * error 87 --
 *
 *   "DefaultGateway 10.0.0.3 is not on the same network segment (subnet)
 *    that is defined by the IP address 38.180.186.13 and PrefixLength 32"
 *
 * -- el mismo problema de gateway fuera de subred que en Linux se resuelve con
 * `on-link`. Cuando eso pasaba, el plugin abortaba y la VM se quedaba con una
 * APIPA 169.254.x.x, o sea sin red. Aca se instala primero el gateway como
 * alcanzable on-link (NextHop 0.0.0.0) y recien despues la ruta por defecto
 * colgando de el, que es la unica secuencia que Windows acepta.
 */
/**
 * Mete un bloque de PowerShell adentro del `else` del user-data.
 *
 * Existe para poder COMPARTIR el bloque de rutas con `windowsNetwork` en vez de
 * copiarlo: son dos scripts distintos que hacen el mismo procedimiento, y esa
 * parte -- la de los dos almacenes de rutas-- es la que ya se pago cara una vez.
 */
function sangrar (texto, espacios) {
  const relleno = ' '.repeat(espacios)
  return texto.split('\n').map((l) => (l ? relleno + l : l)).join('\n')
}

function buildWindowsUserData ({
  hostname, adminUser = 'Administrator', password,
  ipAddress, prefixLen, gatewayIp, mtu = config.infra.mtu,
  dnsServers = config.infra.dnsServers, sshPublicKey
}) {
  const dnsList = dnsServers.map((d) => `'${d}'`).join(',')

  return `#ps1_sysnative
# Generado por CIBERCP -- configuracion inicial de la VM Windows.
$ErrorActionPreference = 'Continue'
Start-Transcript -Path 'C:\\cibercp-init.log' -Append

# --- Credenciales -----------------------------------------------------------
# Habilitar la cuenta NO es defensa en profundidad: en los SKU CLIENTE de Windows
# -- Windows 10 LTSC entre ellos-- la cuenta integrada llega deshabilitada. La
# apaga capisp.dll::DisableAdministratorIfApplicable, que corre tanto en el
# sysprep de la plantilla como en el pase specialize del primer arranque de cada
# clon. Sin eso la contrasena se aplica igual y el login falla siempre.
#
# Y se la busca POR SID, no por nombre: las plantillas del ciber estan en
# espanol, donde se llama Administrador y el grupo Administradores. Nombrarlos en
# ingles hacia que cloudbase-init creara una cuenta NUEVA con ese nombre y que el
# alta en el grupo fallara, o sea que el usuario entraba a su maquina sin ser
# administrador. El detalle completo esta en services/windowsAdminAccount.js.
${windowsAdminAccount.scriptDeCuentaAdmin({ adminUser, password })}

# --- Nombre de equipo -------------------------------------------------------
# NetBIOS admite 15 caracteres; el panel ya recorta, esto es defensa en fondo.
$target = '${hostname}'
if ($env:COMPUTERNAME -ne $target) {
    Rename-Computer -NewName $target -Force -ErrorAction SilentlyContinue
}

# --- Red estatica -----------------------------------------------------------
# Espera activa por el adaptador: cloudbase-init puede correr el user-data antes
# de que el driver virtio termine de enumerar la placa. Sin esta espera el
# bloque se salteaba en silencio y la VM arrancaba sin IP (bug real observado).
$nic = $null
for ($try = 1; $try -le 30; $try++) {
    $nic = Get-NetAdapter -Physical -ErrorAction SilentlyContinue |
           Where-Object { $_.Status -eq 'Up' } | Select-Object -First 1
    if ($nic) { break }
    Write-Output "[cibercp] esperando adaptador de red... intento $try"
    Start-Sleep -Seconds 3
}

if (-not $nic) {
    Write-Output '[cibercp] ERROR: no apareci\u00f3 ning\u00fan adaptador de red'
} else {
    $idx = $nic.ifIndex
    Write-Output "[cibercp] adaptador: $($nic.Name) (ifIndex=$idx)"

    # PONER primero, SACAR despues. Este script corre en el primer arranque, que
    # es justo cuando Windows se reinicia solo (el Rename-Computer de arriba, mas
    # el reinicio con el que cloudbase-init termina), y el reinicio lo mata a
    # mitad de camino: en la VM «desarollo-lucho» (2026-08-18, Windows 10 LTSC) el
    # transcript se corta en "The pipeline has been stopped" un segundo despues de
    # detectar la placa.
    #
    # Cuando este bloque abria borrando, ese corte dejaba a la VM con IP -- que
    # vuelve sola al arrancar, es configuracion persistente-- y SIN puerta de
    # enlace, que era lo unico que el borrado se habia llevado. Todo lo de aca es
    # idempotente, asi que ponerlo primero no cuesta nada y cierra la ventana.
    # El caso completo esta en el encabezado de services/windowsNetwork.js.
    Set-NetIPInterface -InterfaceIndex $idx -Dhcp Disabled -ErrorAction SilentlyContinue
    New-NetIPAddress -InterfaceIndex $idx -IPAddress '${ipAddress}' -PrefixLength ${prefixLen} -ErrorAction SilentlyContinue | Out-Null
${gatewayIp ? sangrar(windowsNetwork.bloqueDeRutas(gatewayIp, prefixLen), 4) : ''}

    Set-DnsClientServerAddress -InterfaceIndex $idx -ServerAddresses @(${dnsList}) -ErrorAction SilentlyContinue

    # MTU 1400: impuesto por el tunel WireGuard del host. Sin esto, los paquetes
    # grandes se fragmentan o se pierden y la VM "tiene internet pero no anda".
    Set-NetIPInterface -InterfaceIndex $idx -NlMtuBytes ${mtu} -ErrorAction SilentlyContinue
    netsh interface ipv4 set subinterface $idx mtu=${mtu} store=persistent | Out-Null

    # Y recien ahora, lo que sobra: las OTRAS direcciones del adaptador (la APIPA
    # 169.254.x.x que Windows se autoasigna cuando el DHCP falla) y las rutas por
    # defecto que apunten a otro lado. La configuracion del panel nunca entra en
    # estos filtros.
    Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -ne '${ipAddress}' } |
        Remove-NetIPAddress -Confirm:$false -ErrorAction SilentlyContinue
${gatewayIp
    ? `    foreach ($store in 'ActiveStore', 'PersistentStore') {
        Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -PolicyStore $store -ErrorAction SilentlyContinue |
            Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' -and $_.NextHop -ne '${gatewayIp}' } |
            Remove-NetRoute -Confirm:$false -ErrorAction SilentlyContinue
    }`
    : ''}

    # Verificacion: se miran los DOS hechos, la IP y la puerta de enlace. Con la
    # IP sola, una VM que quedo sin ruta por defecto pasa por sana -- que es
    # exactamente como se escapo el bug de LTSC. Si falta alguna se reintenta una
    # vez: barato, y evita entrar por consola a arreglarlo a mano.
    $ipOk = [bool](Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -eq '${ipAddress}' })
    $default = Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' } | Select-Object -First 1
    $gwOk = ${gatewayIp ? `[bool]($default -and $default.NextHop -eq '${gatewayIp}')` : '$true'}
    if (-not $ipOk) {
        Write-Output '[cibercp] la IP no quedo aplicada, reintentando'
        Start-Sleep -Seconds 5
        New-NetIPAddress -InterfaceIndex $idx -IPAddress '${ipAddress}' -PrefixLength ${prefixLen} -ErrorAction SilentlyContinue | Out-Null
    }
${gatewayIp
    ? `    if (-not $gwOk) {
        Write-Output '[cibercp] la ruta por defecto no quedo aplicada, reintentando'
        Start-Sleep -Seconds 5
${sangrar(windowsNetwork.bloqueDeRutas(gatewayIp, prefixLen), 8)}
    }`
    : ''}
    Write-Output '[cibercp] configuracion de red aplicada:'
    Get-NetIPAddress -InterfaceIndex $idx -AddressFamily IPv4 | Format-Table IPAddress,PrefixLength -AutoSize | Out-String
    Get-NetRoute -InterfaceIndex $idx -AddressFamily IPv4 | Where-Object { $_.DestinationPrefix -eq '0.0.0.0/0' } |
        Format-Table DestinationPrefix,NextHop -AutoSize | Out-String
}

# --- Acceso remoto ----------------------------------------------------------
Set-ItemProperty -Path 'HKLM:\\System\\CurrentControlSet\\Control\\Terminal Server' -Name 'fDenyTSConnections' -Value 0
Enable-NetFirewallRule -DisplayGroup 'Remote Desktop' -ErrorAction SilentlyContinue
${sshPublicKey
    ? `
# Clave SSH: solo aplica si el usuario instalo el servidor OpenSSH opcional.
$sshDir = "$env:ProgramData\\ssh"
if (Test-Path $sshDir) {
    Set-Content -Path "$sshDir\\administrators_authorized_keys" -Value '${sshPublicKey}' -Encoding ascii
    icacls "$sshDir\\administrators_authorized_keys" /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F'
}`
    : ''}

Stop-Transcript
`
}

// --- Seed ISO ----------------------------------------------------------------

/**
 * Ruta del ISO de seed de una VM. Es una convencion de nombre, no un dato
 * guardado, asi que renombrar la VM obliga a renombrar tambien el archivo (lo
 * hace `vmProvisioning.editVm`): si no, el dominio renombrado seguiria apuntando
 * a un ISO con el nombre viejo.
 */
function seedIsoPathFor (vmName) {
  return path.join(config.infra.seedIsoPath, `${vmName}-seed.iso`)
}

/** Ruta de trabajo del seed de una reinstalacion, al lado del definitivo. */
function seedIsoTempPathFor (vmName) {
  return `${seedIsoPathFor(vmName)}.new`
}

/**
 * Arma el ISO NoCloud con `cloud-localds` y lo deja en `config.infra.seedIsoPath`.
 * Los archivos fuente se escriben en un temporal del proceso, no en el destino.
 *
 * `destPath` permite escribirlo en otro lado, y lo usa la reinstalacion: el seed
 * nuevo se arma con nombre `.new` y se pone en su lugar recien cuando el disco
 * nuevo tambien esta listo. Sobrescribir el seed de una VM antes de reemplazarle
 * el disco la dejaria, si el proceso muere en el medio, con una configuracion
 * que su disco viejo ya no va a ejecutar.
 */
async function generateSeedIso ({ vmName, userData, metaData, networkConfig, destPath: destino }) {
  await fs.mkdir(config.infra.seedIsoPath, { recursive: true })

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibercp-seed-'))
  const userDataPath = path.join(tmpDir, 'user-data')
  const metaDataPath = path.join(tmpDir, 'meta-data')
  const networkConfigPath = path.join(tmpDir, 'network-config')
  const destPath = destino || seedIsoPathFor(vmName)

  try {
    const writes = [
      fs.writeFile(userDataPath, userData),
      fs.writeFile(metaDataPath, metaData)
    ]
    if (networkConfig) writes.push(fs.writeFile(networkConfigPath, networkConfig))
    await Promise.all(writes)

    const args = []
    if (networkConfig) args.push('--network-config', networkConfigPath)
    args.push(destPath, userDataPath, metaDataPath)

    await exec('cloud-localds', args)
    return destPath
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

async function deleteSeedIso (isoPath) {
  if (!isoPath) return
  await fs.unlink(isoPath).catch((err) => {
    if (err.code !== 'ENOENT') throw err
  })
}

/**
 * Pone en su lugar un seed que se armo aparte. Atomico dentro del mismo
 * filesystem, igual que `diskImage.promoteDisk`, y por el mismo motivo: la
 * reinstalacion no puede dejar a la VM ni un instante apuntando a medio seed.
 */
async function promoteSeedIso (tempPath, finalPath) {
  await fs.rename(tempPath, finalPath)
}

module.exports = {
  seedIsoPathFor,
  seedIsoTempPathFor,
  generateInitialPassword,
  generateWindowsPassword,
  hashPassword,
  prefixToNetmask,
  gatewayInSubnet,
  buildMetaData,
  buildUserData,
  buildNetworkConfig,
  buildWindowsUserData,
  generateSeedIso,
  deleteSeedIso,
  promoteSeedIso
}
