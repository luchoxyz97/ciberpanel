# Generar plantillas

Guía operativa: qué correr, en qué orden y cómo saber que salió bien.

**El porqué de cada decisión** —por qué las VMs Windows no reciben `network-config`,
por qué hace falta la clave GVLK, cómo se configura la red en el primer arranque,
diagnóstico cuando una plantilla no anda— está en **`docs/plantillas.md`**. Ese
documento explica; este ejecuta.

Una plantilla es un `.qcow2` en `/var/lib/libvirt/templates` registrado en la
tabla `os_templates`. El panel **clona** ese archivo por cada VM, así que la
plantilla se arma una vez y se usa muchas.

---

## Linux — 2 minutos

Las imágenes cloud oficiales ya traen `cloud-init` adentro: no hay nada que
instalar.

```bash
sudo ./templates/fetch-linux.sh            # todas
sudo ./templates/fetch-linux.sh ubuntu     # una sola
./templates/fetch-linux.sh --list          # cuáles conoce

cd backend && npx knex seed:run --specific=03_os_templates.js
```

El script hace tres comprobaciones que, si fallan, se descubrirían recién al
crear la primera VM —y ahí el síntoma no apunta a la plantilla—:

| Comprobación | Qué evita |
|---|---|
| Que sea **qcow2** de verdad | Varias distros publican `.img` en formato raw: clonarlo funciona, pero ocupa el tamaño completo y pierde el copy-on-write |
| El **tamaño virtual** | Es el piso de `min_disk_gb`. Un clon nunca puede ser más chico que su *backing file*, y con un mínimo menor el alta falla al copiar el disco |
| Que la descarga esté **completa** | Un corte a mitad deja un qcow2 truncado; sin verificar quedaría publicado igual |

Descarga a un `.parcial` y sólo renombra al final, así un corte no deja un
archivo a medias con el nombre bueno.

### Agregar otra distro

Sumá una línea al array `IMAGENES` de `fetch-linux.sh` (formato
`slug|archivo|url`) y una entrada al array `TEMPLATES` de
`backend/seeds/03_os_templates.js`. O, sin tocar código, bajala a mano y
cargala desde **Plantillas → Nueva** en el panel.

Requisitos de la imagen: `cloud-init` con datasource **NoCloud**, y
`console=ttyS0` en la línea de arranque del kernel —es lo que hace funcionar la
consola de texto del panel—. Las imágenes cloud oficiales ya traen las dos cosas.

---

## Windows — 40 minutos, casi todo de espera

Windows no publica imágenes cloud, así que hay que **instalarlo** una vez de
forma desatendida y dejarlo listo con `sysprep`.

### Una sola vez: conseguir lo que no está en el repo

```bash
sudo ./templates/fetch-payload.sh
```

Baja el instalador de cloudbase-init (62 MB) y la ISO de drivers virtio
(~700 MB). No están versionados porque son binarios de terceros, pesados y con
su propia cadencia: meterlos al repo lo haría inmanejable y quedarían viejos
igual.

**La ISO de instalación de Windows la conseguís vos** por los canales de
Microsoft y la dejás en `/var/lib/libvirt/isos/`.

### Por cada edición

```bash
# 1. Qué ediciones trae la ISO, para saber el índice
sudo mount -o loop,ro /var/lib/libvirt/isos/win2022.iso /mnt
wiminfo /mnt/sources/install.wim          # (apt install wimtools)
sudo umount /mnt

# 2. Generar el ISO de respuestas
sudo ./templates/make-unattend.sh win2022 2 2k22 VDYBN-27WPP-V4HQT-9VMD4-VMK7H

# 3. Lanzar el build. Windows se instala solo; la VM se apaga sola al terminar.
sudo ./templates/build-windows.sh win2022 /var/lib/libvirt/isos/win2022.iso

# 4. Publicar
sudo mv /var/lib/libvirt/build/win2022/win2022.qcow2 \
        /var/lib/libvirt/templates/win2022-cloudbase.qcow2
cd backend && npx knex seed:run --specific=03_os_templates.js
```

> **El apagado de la VM ES la señal de que terminó.** `setup.ps1` cierra con
> `sysprep /generalize /shutdown`, así que no hay que buscar ningún mensaje: si
> la VM se apagó sola, el build salió bien. Si sigue encendida después de una
> hora, algo se plantó —mirá la consola con `virsh console vpscp-build-<slug>`
> o el VNC—.

Los índices de cada edición, las carpetas de drivers virtio por versión de
Windows y las claves GVLK están tabulados en `docs/plantillas.md`.

### La clave GVLK no es una licencia

El instalador **exige** una clave de producto y un `<ProductKey>` vacío no
sirve: se planta con *"Windows cannot read the ProductKey setting"*. Las GVLK
son las claves genéricas que Microsoft **publica** para instalar medios de
volumen. La activación real corre por cuenta del dueño de la VM.

### Si el build se planta

`type-into-vm.sh` tipea texto en la VM por `virsh send-key`. Es el rescate para
destrabar un instalador a mano sin depender de la red del huésped.

> Ojo con los símbolos: QEMU infiere Shift para las **letras** pero no para
> `!@#$%…`, así que un `#` mandado tal cual llega como `3`. El script lo
> resuelve; escribir a mano por `send-key`, no.

---

## Estructura

```
templates/
├── fetch-linux.sh     Descarga y verifica las imágenes cloud de Linux
├── fetch-payload.sh   Baja cloudbase-init y los drivers virtio (Windows)
├── make-unattend.sh   Genera autounattend.xml + el ISO de respuestas
├── build-windows.sh   Define y arranca la VM de build desatendido
├── type-into-vm.sh    Tipea por send-key (rescate manual de un build)
└── payload/           Lo que se copia adentro del Windows que se está armando
    ├── setup.ps1                     Instala virtio, cloudbase-init y hace sysprep
    ├── cloudbase-init.conf           Configuración de servicio
    └── cloudbase-init-unattend.conf  Configuración de la fase sysprep
```

Los scripts escriben sus artefactos en `/var/lib/libvirt/build` (no se
versiona: son GB) y leen el payload de esta misma carpeta. Las dos rutas se
pueden mover con `VPSCP_BUILD_DIR` y `VPSCP_PAYLOAD_DIR`.

**El MSI de cloudbase-init va adentro de `payload/`** cuando corrés
`fetch-payload.sh`, y está en el `.gitignore`: pesa 62 MB.

---

## Verificar una plantilla nueva

La prueba real es crear una VM con ella. Después, desde el panel:

```bash
# Linux — el agente responde y la IP quedó puesta
virsh qemu-agent-command <vm> '{"execute":"guest-network-get-interfaces"}'

# Windows — el script del panel dejó su rastro
#   C:\vpscp-init.log   (si NO existe, el user-data nunca corrió)
```

En Windows, que la red no quede puesta al primer arranque **es esperable**:
cloudbase-init demostró no ser confiable y por eso el panel la reconcilia solo
por el guest agent. Lo que importa es que termine con la IP correcta, no que la
haya puesto cloudbase-init.
