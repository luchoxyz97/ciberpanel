# Plantillas de sistema operativo

> **¿Buscás los comandos para armar una?** Están en **`templates/README.md`**, al lado de los
> scripts. Este documento es el que explica **por qué** cada paso es como es: por qué las VMs
> Windows no reciben `network-config`, por qué hace falta la clave GVLK, cómo se configura la red en
> el primer arranque y qué mirar cuando una plantilla no anda.

Una **plantilla** es un archivo `.qcow2` en `/var/lib/libvirt/templates` que el panel clona
(con *backing file*, no copia completa) cada vez que se crea una VM. La configuración
—nombre de host, usuario, contraseña, IP estática, máscara, puerta de enlace y **MTU 1400**—
no está dentro de la imagen: se inyecta en el primer arranque mediante un **seed NoCloud**
que el panel genera por VM.

Ese seed es un ISO con etiqueta `cidata` que contiene `user-data`, `meta-data` y
`network-config`. Lo consume:

| Familia | Agente dentro de la imagen | Se instala |
|---|---|---|
| Linux | `cloud-init` | ya viene en las imágenes cloud oficiales |
| Windows | `cloudbase-init` | lo instala el script de build |

Las dos familias comparten el **mismo** mecanismo de seed, así que el backend tiene una sola
ruta de código (`src/services/cloudInit.js`).

> **No hay reinstalación.** Por decisión de producto, cambiar el sistema operativo de una VM
> se hace **borrándola y creándola de nuevo**. Eso evita el estado intermedio más peligroso
> (una VM a medio reclonar con la IP todavía asignada) y deja al alta como el único camino
> que escribe un disco.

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
cd /opt/vpscp/backend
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
#    templates/make-unattend.sh <slug> <índice-wim> <carpeta-drivers-virtio> <GVLK>
./make-unattend.sh win2022 2 2k22 'VDYBN-27WPP-V4HQT-9VMD4-VMK7H'

# 3. Lanzar el build (instala solo; ~20-40 min)
./build-windows.sh win2022 /var/lib/libvirt/isos/<tu-iso>.iso
```

El **apagado del dominio es la señal de que terminó**: `setup.ps1` cierra con
`sysprep /generalize /oobe /shutdown`.

```bash
# 4. Verificar y publicar
virt-cat -a win2022/win2022.qcow2 /vpscp-setup.log | tail
virt-ls -a win2022/win2022.qcow2 /Windows/System32/Sysprep | grep succeeded

virsh undefine vpscp-build-win2022
mv win2022/win2022.qcow2 /var/lib/libvirt/templates/windows-server-2022.qcow2
chmod 644 /var/lib/libvirt/templates/windows-server-2022.qcow2

cd /opt/vpscp/backend && npx knex seed:run --specific=03_os_templates.js
```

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
#   C:\vpscp-init.log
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
