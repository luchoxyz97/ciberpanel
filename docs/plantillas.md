# Plantillas de sistema operativo

> **¿Solo querés armar una?** Se hace **desde el panel** y no hace falta consola del host: ver
> §0. Los comandos de los scripts —el camino de rescate— están en **`templates/README.md`**.
>
> Este documento es el que explica **por qué** cada paso es como es: por qué las VMs Windows no
> reciben `network-config`, por qué hace falta la clave GVLK, cómo se configura la red en el primer
> arranque y qué mirar cuando una plantilla no anda.

Una **plantilla** es un archivo `.qcow2` en `/var/lib/libvirt/templates` que el panel clona
(con *backing file*, no copia completa) cada vez que se crea una VM. La configuración
—nombre de host, usuario, contraseña, IP estática, máscara, puerta de enlace y **MTU 1400**—
no está dentro de la imagen: se inyecta en el primer arranque mediante un **seed NoCloud**
que el panel genera por VM.

Ese seed es un ISO con etiqueta `cidata` que contiene `user-data`, `meta-data` y
`network-config`. Lo consume:

| Familia | Agente dentro de la imagen | Se instala |
|---|---|---|
| Linux | `cloud-init` | ya viene en las imágenes cloud oficiales; en una instalada a mano lo pone el kit |
| Windows | `cloudbase-init` | lo instala el kit del panel, o el script de build |

Las dos familias comparten el **mismo** mecanismo de seed, así que el backend tiene una sola
ruta de código (`src/services/cloudInit.js`).

> **Reinstalar usa la MISMA plantilla y el mismo seed.** `POST /vms/:id/reinstall` vuelve a
> clonar la plantilla con la que se creó la VM, así que no hay una segunda ruta de código que
> escriba discos: `buildSeed` sigue siendo una sola. El estado intermedio que se temía —una VM
> a medio reclonar con la IP todavía asignada— se evita construyendo el disco y el seed nuevos
> **al lado** de los viejos y cambiándolos con `rename(2)`. Detalle en el README, sección
> «Reinstalar el sistema operativo».

---

## 0. Armarlas desde el panel

Desde el **2026-08-20** una plantilla se arma sin consola del host. Lo que sigue en las secciones 1 y
2 son los scripts, que siguen siendo el camino de rescate cuando el backend no está y la referencia de
la que salió el porte. Lo que cambia es cuál es el camino normal.

**Por qué se hizo.** Los scripts alcanzaban para cinco plantillas. No alcanzan para un **catálogo**
—Windows 7, 8.1, 10, 11, Server, Debian, Mint—, que es lo que hace vendible al panel. Y para 7 y 8.1
los scripts nunca sirvieron: no hay imagen cloud y el desatendido de la sección 2 no los cubre.

### Dos recorridos, un solo final

**A. Cualquier sistema, instalado a mano.** Es el único camino para 7 y 8.1, y funciona para todo.

1. VM vacía + ISO montado, instalar por la consola del panel como siempre.
2. Ficha de la VM → **Preparar para plantilla**. El panel arma un ISO con el kit
   (`services/templateKit.js`) y lo monta: en Windows es el `templates/payload/` entero, en Linux un
   `setup.sh` que instala `cloud-init` y `qemu-guest-agent`, fija el datasource **NoCloud** y agrega
   `console=ttyS0`.
3. Correr el comando adentro. El botón **«Tecleármelo adentro»** lo manda por `virsh send-key`
   (`services/vmTyping.js`), que funciona **sin red, sin puertos y sin agente** — que es exactamente
   la situación de una VM recién instalada.
4. **La VM se apaga sola.** Ese apagado es la señal, igual en las dos familias.
5. **Publicar como plantilla.**

**B. Windows desatendido.** Plantillas → **Armar Windows**. Cubre 10, 11 y Server.

El panel lee las ediciones del ISO y **deduce los cuatro parámetros** que la sección 2 le pide
tecleados al operador: índice del WIM, carpeta de drivers virtio, rama y clave GVLK. Al terminar, la
VM se apaga sola y el backend **encadena la publicación solo**.

### Por qué el kit no se dispara solo

Podría intentarse por el guest agent. Pero el agente es una de las cosas que el kit **instala**: en la
VM donde hace falta, no está. Y en la rama cliente ya está comprobado que ni `FirstLogonCommands` ni
`SetupComplete.cmd` son confiables (§2). Disparar a mano no es un atajo: es el mecanismo que funciona.

### Qué deduce el panel, y de dónde

| Dato | De dónde sale | Qué reemplaza |
|---|---|---|
| Rama | `Installation Type` del WIM (`Client` / `Server` / `Server Core`) | El 5º argumento de `make-unattend.sh`, que si no se pasaba se **adivinaba** del nombre de la carpeta de drivers |
| Carpeta virtio | Versión mayor/menor y **build** | El 3er argumento |
| Clave GVLK | `Edition ID` | El 4º argumento |
| Índice del WIM | La edición elegida del desplegable | El 2º argumento |

**Windows 11 declara `Major Version: 10`**, igual que Windows 10; lo único que los separa es el build
(22000 es el corte). Y la carpeta virtio se **valida contra las que el ISO de virtio del host
realmente trae**: si falta, el panel frena antes en vez de dejar que el instalador se plante en «no
drives found» media hora después.

> **La trampa del nombre del ISO, resuelta sola.** La tabla de GVLK de §«Claves GVLK» advierte que la
> clave va con la **edición** y no con el nombre del archivo. El panel la busca por `Edition ID`, así
> que en el medio `..._iot_enterprise_ltsc_...` le pone al índice 1 (`EnterpriseS`) la clave correcta
> y al índice 2 (`IoTEnterpriseS`) **ninguna**: pide que la peguen. Lo que no está en la tabla no se
> inventa — una clave equivocada hace abortar al instalador con un error que no apunta a la clave.

### Qué se comprueba antes de publicar

El preflight (`services/templatePublish.js`) mira el disco y **explica**. Bloquean: dueño que no es
administrador, VM encendida, otra publicación en curso, falta de espacio. Avisan sin bloquear: falta
de `cloud-init`/`cloudbase-init`, falta del guest agent, Windows sin rastro de `sysprep`, y Windows
**sin drivers virtio** — el aviso más caro, porque el panel le da disco virtio a todos los clones y la
VM nueva arrancaría en pantalla azul, un síntoma que no se parece a un problema de plantilla.

> **En Windows, `virt-inspector` no sirve para saber qué hay instalado.** Medido el 2026-08-20 contra
> `windows-10-ltsc-2021.qcow2` —construida por `payload/setup.ps1`, o sea que tiene cloudbase-init,
> virtio y el agente— devuelve cinco entradas y **tres son GUIDs crudos**: para los productos
> instalados por MSI no resuelve el `DisplayName`. Detectar por ahí habría puesto «esta imagen no trae
> cloudbase-init» en **todas** las plantillas Windows del panel. Lo estable son los directorios que
> dejan los instaladores: `Cloudbase Solutions`, `Qemu-ga`, `Virtio-Win`. En Linux la base de paquetes
> sí sirve, con una salvedad: `cloud-guest-utils` y `qemu-utils` **no** son `cloud-init` ni
> `qemu-guest-agent`, y contarlos daría por buena una plantilla que arranca sin IP.

### Qué hace la publicación

`qemu-img convert` a una copia —nunca sobre el disco de la VM origen—, que además **aplana la cadena
de backing files**; después `virt-sysprep` con una lista explícita de operaciones; después un `rename`
atómico y el alta en `os_templates`. El detalle de cada decisión está en el docblock de
`services/templatePublish.js` y en `docs/api.md` §3.7.

La advertencia de **nunca pisar un `.qcow2` publicado** (§«Publicar una versión nueva») sigue valiendo
y ahora la aplica el panel solo: el nombre lleva fecha y sufijo, y el archivo viejo se conserva.

---

## 1. Plantillas Linux (lo más automático)

No se instala nada: se descarga la imagen cloud oficial, que ya trae `cloud-init` adentro.

```bash
cd /var/lib/libvirt/templates

# Ubuntu
curl -fL -o ubuntu-26.04-cloud-amd64.qcow2 \
  https://cloud-images.ubuntu.com/releases/26.04/release/ubuntu-26.04-server-cloudimg-amd64.img

# Debian
curl -fL -o debian-13-cloud-amd64.qcow2 \
  https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2

# AlmaLinux
curl -fL -o almalinux-10-cloud-amd64.qcow2 \
  https://repo.almalinux.org/almalinux/10/cloud/x86_64/images/AlmaLinux-10-GenericCloud-latest.x86_64.qcow2
```

Registrarlas en el catálogo:

```bash
cd /opt/cibercp/backend
npx knex seed:run --specific=03_os_templates.js
```

El seed solo registra las plantillas cuyo archivo **existe**, y es idempotente: reejecutarlo
actualiza los metadatos sin duplicar filas ni desasociar VMs ya creadas.

Para agregar otra distro, sumá una entrada al array `TEMPLATES` de
`backend/seeds/03_os_templates.js`, o cargala desde la UI (**Plantillas → Nueva plantilla**).

### Requisitos de una imagen Linux

- Formato `qcow2` (`qemu-img info` debe decir `file format: qcow2`).
- `cloud-init` instalado y habilitado, con el datasource **NoCloud**.
- `console=ttyS0` en la línea de arranque del kernel — es lo que hace funcionar la consola de
  texto del panel. Las imágenes cloud oficiales ya lo traen.
- `min_disk_gb` **nunca** menor al tamaño virtual de la imagen: un clon no puede ser más chico
  que su *backing file*.

---

## 2. Plantillas Windows

Windows no tiene imágenes cloud oficiales, así que la plantilla se **arma** con una instalación
desatendida. Todo el proceso está automatizado en `/var/lib/libvirt/build/`.

### Qué se necesita

- La ISO de instalación en `/var/lib/libvirt/isos/`.
- La ISO de drivers `virtio-win` (el instalador no ve el disco `virtio` sin ella).
- `CloudbaseInitSetup_x64.msi` en `/var/lib/libvirt/build/payload/`
  (de <https://cloudbase.it/downloads/CloudbaseInitSetup_Stable_x64.msi>).

### Pasos

```bash
cd /var/lib/libvirt/build

# 1. Averiguar el índice de la edición que se quiere instalar
mount -o loop,ro /var/lib/libvirt/isos/<tu-iso>.iso /mnt/isotest
wiminfo /mnt/isotest/sources/install.wim | grep -E '^(Index|Name)'
umount /mnt/isotest

# 2. Generar el ISO de respuestas
#    make-unattend.sh <slug> <índice-wim> <carpeta-drivers-virtio> <GVLK> [rama]
#    La rama (client|server) se deduce de los drivers si no se pasa, y el script
#    rechaza combinaciones incoherentes (w10 declarado como server, por ejemplo).
./make-unattend.sh win2022 2 2k22 'VDYBN-27WPP-V4HQT-9VMD4-VMK7H' server

# 3. Lanzar el build (instala solo; ~20-40 min)
./build-windows.sh win2022 /var/lib/libvirt/isos/<tu-iso>.iso

# 4. Sacarle la particion de recuperacion, ANTES de publicar
sudo ./sin-recuperacion.sh /var/lib/cibercp/templates/<la-imagen>.qcow2
```

> ### El paso 4 no es opcional, y el autounattend no lo puede evitar
>
> `make-unattend.sh` pide **una sola** partición primaria que ocupe todo el
> disco. Windows Setup arma **tres** igual: Sistema, `C:`, y una de
> **recuperación** (WinRE) que pone **detrás** de `C:`. Eso lo decide el
> instalador y no hay forma de desactivarlo desde el archivo de respuestas.
>
> Lo que rompe es el tamaño del disco de cada clon. El disco se crea del tamaño
> que dice el plan —80 GB sobre una plantilla de 40, por ejemplo—, pero el
> espacio nuevo queda **detrás de la de recuperación**, no de `C:`, y `C:` no
> puede crecer con otra partición en el medio. Peor: `cloudbase-init` trae
> `ExtendVolumesPlugin`, que extiende TODOS los volúmenes y le da los 40 GB a la
> de recuperación. Windows la monta como `D:` y el cliente ve *«un disco vacío de
> 40 GB al lado del mío»* con `C:` intacta. Se reportó exactamente así.
>
> Sin esa partición, `C:` es la última del disco y el espacio le toca a ella.
> Comprobado sobre un clon de cada plantilla con el plan en 80 GB: `C:` quedó en
> **79,90 GB** (Windows 11) y **79,95 GB** (Windows 10).
>
> Se pierde el entorno de recuperación —`reagentc` va a decir que está
> deshabilitado—. En una máquina de sesión que se destruye al terminar no cumple
> ninguna función.
>
> Las dos plantillas que están hoy en producción ya pasaron por esto el
> 2026-08-23, sobre las imágenes ya publicadas. El paso queda documentado para
> la próxima que se arme desde cero.

> ### La rama CLIENTE no termina sola: hay que rematarla a mano
>
> En Windows **Server** el build es desatendido de punta a punta. En la rama
> **cliente** (Windows 10/11, LTSC) **no**, y conviene saberlo antes de dejarlo
> corriendo esperando que termine solo. Probado el 2026-08-09, tres intentos:
>
> | Disparador de `setup.ps1` | Qué pasó |
> |---|---|
> | `<FirstLogonCommands>` | El log de OOBE registra `[Shell Unattend] LogonCommands: Set command '...'` y acto seguido `UserOOBEController::Exit()`, **sin ejecutarlo**. El sistema llega al escritorio y `setup.ps1` nunca corre. Pasa **con y sin** `SkipMachineOOBE`/`SkipUserOOBE`, así que no era eso. |
> | `SetupComplete.cmd` copiado en `specialize` | El archivo **queda escrito** en `C:\Windows\Setup\Scripts\` (verificado con `virt-ls`), pero en una instalación **fresca desde medio** Windows no lo ejecuta al terminar el setup. |
>
> Ojo con la asimetría, porque es la que importa: `SetupComplete.cmd` **sí se
> ejecuta en el primer arranque de un clon ya sysprepeado**. Eso está verificado
> y es en lo que se apoya el panel para arreglar la cuenta `Administrator` de
> cada VM nueva (`services/windowsFirstBoot.js`). Lo que no funciona es usarlo
> para automatizar *la construcción de la plantilla*.
>
> Además, sin declarar los locales en el pase `oobeSystem` el build ni siquiera
> llega al escritorio: se queda esperando en **«Let's start with region. Is this
> right?»**. Ningún `Hide*Page` cubre esa pantalla. Ya está resuelto en
> `make-unattend.sh`, pero es la primera cosa a mirar si un build cliente parece
> colgado.
>
> **Procedimiento para la rama cliente**: dejar correr el build hasta el
> escritorio y disparar `setup.ps1` a mano con `templates/type-into-vm.sh`. El
> resto (MSIs, cloudbase-init, RDP, `SetupComplete.cmd` horneado, sysprep) sigue
> siendo automático.

El **apagado del dominio es la señal de que terminó**: `setup.ps1` cierra con
`sysprep /generalize /oobe /shutdown`.

```bash
# 4. Verificar y publicar
virt-cat -a win2022/win2022.qcow2 /cibercp-setup.log | tail
virt-ls -a win2022/win2022.qcow2 /Windows/System32/Sysprep | grep succeeded

virsh undefine cibercp-build-win2022
# OJO con el nombre: ver la advertencia de abajo. Publicar SIEMPRE con sufijo de
# versión y actualizar `image_path`, nunca pisar el archivo anterior.
mv win2022/win2022.qcow2 /var/lib/libvirt/templates/windows-server-2022-r2.qcow2
chmod 644 /var/lib/libvirt/templates/windows-server-2022-r2.qcow2

# El seed toma el nombre de archivo de su propia tabla TEMPLATES: actualizalo ahí
# antes de correrlo, o la próxima corrida revierte el `image_path`.
cd /opt/cibercp/backend && npx knex seed:run --specific=03_os_templates.js
```

> ### ⚠️ Nunca sobrescribas el `.qcow2` de una plantilla publicada
>
> Los discos de las VMs son **overlays con backing file** hacia el archivo de la plantilla
> (`qemu-img create -b`). Pisarlo **corrompe todas las VMs creadas a partir de ella**, en
> silencio y sin vuelta atrás: no falla nada en el momento, la corrupción aparece después.
>
> Publicá siempre con **nombre versionado** y actualizá `image_path` **en la misma fila** de
> `os_templates` (no una fila nueva: el `name` es único y las VMs existentes referencian el
> `template_id`). Las VMs viejas siguen colgadas del archivo viejo y las nuevas nacen del nuevo.
> El archivo anterior se puede borrar recién cuando ninguna VM lo referencie:
>
> ```bash
> for d in /var/lib/libvirt/images/*.qcow2; do
>   qemu-img info -U --backing-chain "$d" | grep -H 'backing file'
> done
> ```

### La rama cliente de Windows: qué verificar, y por qué al revés de lo obvio

En los SKU **cliente** (Windows 10/11, LTSC) `sysprep` llama a
`capisp.dll::DisableAdministratorIfApplicable` y **deshabilita la cuenta `Administrator`
integrada**. Pasa dos veces: al generalizar esta imagen, y otra vez en el pase `specialize` del
primer arranque de **cada clon**. En Windows Server no pasa.

Consecuencia contraintuitiva: en una plantilla cliente, **el bit `ACCOUNTDISABLE` PUESTO es lo
normal**, no la falla. Un chequeo que exija verlo limpio rechaza builds sanos.

```bash
D=/var/lib/libvirt/build/win10ltsc/win10ltsc.qcow2

# Confirmar que el mecanismo es el conocido (rama cliente: la línea DEBE estar):
virt-cat -a $D /Windows/System32/Sysprep/Panther/setupact.log | grep DisableAdministratorIfApplicable

# Y que está la compensación que lo revierte en cada clon:
virt-ls -a $D /Windows/Setup/Scripts        # tiene que aparecer SetupComplete.cmd

# Referencia del flag, si hace falta mirarlo: valor `F`, byte 56 (0x38),
# little-endian. En una plantilla cliente sana da 0x0211; en Server, 0x0010.
virt-win-reg $D 'HKLM\SAM\SAM\Domains\Account\Users\000001F4' | head -2
```

`SetupComplete.cmd` es el **único** hook que corre después de ese `specialize`, como SYSTEM y
antes de cualquier inicio de sesión. Lo hornea `setup.ps1` (sin ninguna contraseña: sólo
`net user Administrator /active:yes`) y el panel escribe encima el suyo al clonar
(`services/windowsFirstBoot.js`). No sirve para una VM **ya instalada**: ahí el motor de setup no
vuelve a correr, y por eso el reseteo de contraseña de Windows exige la VM encendida.

### Carpetas de drivers virtio por versión

| Windows | carpeta |
|---|---|
| Server 2022 | `2k22` |
| Server 2019 | `2k19` |
| Server 2025 | `2k25` |
| Windows 10 | `w10` |
| Windows 11 | `w11` |

### Claves GVLK

El instalador **exige** un `<ProductKey>`: un `<ProductKey>` vacío lo hace abortar con
*"Windows cannot read the `<ProductKey>` setting from the unattend answer file"*. Se usa la
**GVLK pública** que Microsoft publica para instalar medios de volumen. **No es una licencia**:
la activación corre por cuenta del dueño de la VM.

| Edición | GVLK |
|---|---|
| Windows Server 2022 Standard | `VDYBN-27WPP-V4HQT-9VMD4-VMK7H` |
| Windows Server 2022 Datacenter | `WX4NM-KYWYW-QJJR4-XV3QB-6VM33` |
| Windows 10 Enterprise LTSC 2021 | `M7XTQ-FN8P6-TTKYV-9D4CC-J462D` |

> **La clave va con la EDICIÓN que instala el índice del WIM, no con el nombre del ISO.** El ISO
> que usamos se llama `..._iot_enterprise_ltsc_...`, pero con `/IMAGE/INDEX = 1` lo que queda
> instalado es **Enterprise LTSC** (`EditionID = EnterpriseS`; la variante IoT reportaría
> `IoTEnterpriseS`), así que la clave de la tabla es la correcta. El nombre del archivo es lo
> engañoso. Se comprueba **después** del build, sobre la imagen ya construida:
>
> ```bash
> virt-win-reg $D 'HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion' | grep -i EditionID
> ```
>
> Si algún día se cambia el índice a la edición IoT, hay que cambiar también la GVLK: es otra
> clave, y hay que sacarla del listado oficial de Microsoft.

### Qué deja hecho `setup.ps1`

1. Drivers virtio (`virtio-win-gt-x64.msi`) y `qemu-guest-agent` — el agente es lo que después
   permite al panel **detectar el SO** y leer los adaptadores de red desde adentro.
2. `cloudbase-init` con datasource **NoCloud**, para consumir el mismo seed que Linux.
3. RDP habilitado con NLA, y la regla de firewall correspondiente.
4. Sin hibernación, sin suspensión, sin IE ESC, sin Server Manager al iniciar sesión.
5. `sysprep /generalize /oobe /shutdown` — cada clon arranca como una máquina nueva (SID nuevo).

---

## 3. Cómo se configura la red en el primer arranque

El panel calcula la configuración y la escribe en el seed. **No hay DHCP** en esta
infraestructura: la IP es siempre estática.

- El **MTU sale del bridge** (`network_bridges.mtu`), no de una constante. Hoy los dos bridges
  están en **1400**, impuesto por el túnel WireGuard `wg0`.
- Con una IP pública `/32`, la puerta de enlace (`10.0.0.3`) **queda fuera de la subred del
  huésped**. Por eso la ruta por defecto se instala como *on-link*:

  ```yaml
  routes:
    - to: default
      via: 10.0.0.3
      on-link: true      # sin esto la ruta no se puede instalar
  ```

  El equivalente en Windows son dos rutas: primero el gateway como alcanzable
  (`New-NetRoute -DestinationPrefix 10.0.0.3/32 -NextHop 0.0.0.0`) y recién después la default
  colgando de él.

> Este es un punto delicado: usar `gateway4` (o `New-NetIPAddress -DefaultGateway`) deja la VM
> **arrancada pero sin salida a internet**, porque el sistema no puede instalar una ruta hacia
> un gateway que no está en su subred.

### Por qué las VMs Windows NO reciben `network-config`

A las VMs Windows el panel les manda el seed **sin** `network-config`, a propósito.

El `NetworkConfigPlugin` de cloudbase-init no sabe configurar este esquema de direccionamiento:
llama a `MSFT_NetIPAddress.create(..., DefaultGateway=...)` y Windows lo rechaza con el error 87:

```
wmi.x_wmi: DefaultGateway 10.0.0.3 is not on the same network segment (subnet)
that is defined by the IP address 38.180.186.13 and PrefixLength 32
```

Cuando eso pasa el plugin aborta, no configura nada, y la VM queda con una **APIPA
`169.254.x.x/16`** — es decir, sin red. Es el síntoma exacto de "la VM no levantó internet".

Al no mandarle datos de red, el plugin no hace nada y **todo el trabajo queda en el script
PowerShell del user-data**, que sí instala la ruta `on-link` en el orden que Windows acepta.
Ese script además espera hasta 90 s a que el driver virtio enumere la placa: si corre antes de
que el adaptador exista, `Get-NetAdapter` devuelve vacío y la configuración se saltea en
silencio (otro caso real).

Para diagnosticar una VM Windows sin red:

```bash
# Log de cloudbase-init (busca 'error' y 'network')
virsh qemu-agent-command --timeout 10 <vm> '{"execute":"guest-exec","arguments":{
  "path":"powershell.exe","arg":["-NoProfile","-Command",
  "Get-Content \"C:\\Program Files\\Cloudbase Solutions\\Cloudbase-Init\\log\\cloudbase-init.log\" -Tail 60"],
  "capture-output":true}}'

# Log del script del panel
#   C:\cibercp-init.log
```

---

## 4. Verificar una plantilla nueva

Crear una VM de prueba desde el panel y confirmar, dentro del huésped:

```bash
ip -o link show eth0            # debe decir  mtu 1400
ip -o route show default        # debe decir  via <gw> ... onlink
```

Desde el host, el chequeo rápido:

```bash
virsh qemu-agent-command --timeout 5 <vm> '{"execute":"guest-get-osinfo"}'
```

Si el agente responde, la VM tuvo red funcionando (se instaló por `apt`/`msiexec`), la
detección de SO va a funcionar y el panel va a ofrecer la vía de acceso correcta —
SSH en Linux, RDP en Windows.

> **Ojo con el `ping` desde el host:** siempre falla, y no indica un problema.
> La cadena `INPUT` tiene una regla `iifname "wanip" drop` que protege al host descartando
> todo el tráfico que entra por el bridge de VMs, incluidas las respuestas ICMP. Para probar
> conectividad, usá el guest agent o probá desde fuera del host.

---

## 5. Rango de puertos públicos

Los puertos de administración nunca se exponen en su valor estándar: el panel genera un puerto
alto y arma el DNAT (22 o 3389 quedan solo dentro de la VM).

**En esta infraestructura no llega tráfico por encima del puerto 35565**, así que tanto los
puertos que abre el usuario como el rango ofuscado tienen que quedar por debajo:

```ini
PUBLIC_PORT_MIN=1
PUBLIC_PORT_MAX=35565
OBFUSCATED_PORT_MIN=30000
OBFUSCATED_PORT_MAX=35565
```

El backend rechaza con `400` cualquier `public_port` fuera de `PUBLIC_PORT_MIN..PUBLIC_PORT_MAX`.
El techo es un límite real de la red: por encima, el puerto quedaría publicado pero nunca recibiría
una conexión. El piso es 1 porque cada VM publica sobre su propia IP del pool, así que no hay
puerto privilegiado que dos VMs se disputen (ver el README).
