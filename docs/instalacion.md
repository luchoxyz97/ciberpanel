# Instalación del panel en una máquina nueva

Cómo dejar el panel andando desde cero, y cómo volver a levantarlo si se formatea
el host. Está escrito para hacerse en orden: cada paso da por hecho el anterior.

> **Lo que más cuesta no es el panel, es la red.** Instalar el software son cinco
> minutos con `deploy/install.sh`. Lo que lleva tiempo —y lo que rompe todo si
> queda mal— es el túnel, los bridges y las rutas. Por eso la sección de red es
> la más larga y el instalador deliberadamente no la toca.

> **¿Lo estás montando en un hipervisor de casa, sin IPs públicas?** Los pasos 1
> y 2 son los mismos, pero la red no: saltá del paso 2 al **[3L](#3l-alternativa-la-red-en-modo-laboratorio)**
> y de ahí al 5. Los pasos 3 y 4 —el túnel, las rutas /32, el pool— describen la
> topología de un proveedor y ahí no aplican. Se puede alternar después sin
> reinstalar nada: es un ajuste del panel.

---

## 0. Antes de empezar

**Hardware y sistema.** Debian 13 sobre una máquina con virtualización por
hardware (`egrep -c '(vmx|svm)' /proc/cpuinfo` tiene que dar > 0). El host
original tiene 32 cores, 190 GB de RAM y 3,6 TB de disco; el panel funciona con
mucho menos, pero cada VM consume de ahí.

**Qué hace falta tener a mano:**

| | Para qué | ¿Modo laboratorio? |
|---|---|---|
| Un bloque de IPv4 públicas | Las que el panel reparte a las VMs | **No hace falta** |
| Un túnel WireGuard hasta donde estén ruteadas esas IPs | Por ahí entra y sale su tráfico | **No hace falta** |
| Dos dominios (panel y API) | Certificados y CORS | Opcional (ver 3L) |
| Acceso root | libvirt, nftables y la red del host | Sí |
| Una IP fija para el servidor en tu LAN | Ahí se publican los puertos de las VMs | **Sí, imprescindible** |

Si no tenés el túnel, el panel igual instala y arranca: lo que no va a funcionar
es la red de las VMs. Se puede posponer.

---

## 1. Traer el código

```bash
apt-get update && apt-get install -y git
git clone <url-del-repo> /opt/vpscp
cd /opt/vpscp
```

La ruta `/opt/vpscp` no es obligatoria —el instalador se adapta a donde esté el
repo— pero es la que aparece en toda la documentación.

---

## 2. Instalar

```bash
sudo ./deploy/install.sh
```

Hace, en este orden: paquetes (KVM, libvirt, MariaDB, nftables, nginx, Node 22),
`ip_forward`, base de datos con usuario y contraseña al azar, `backend/.env` con
secretos JWT generados, migraciones, seeds, build del frontend a
`/var/www/vpscp-frontend`, directorios de libvirt y la unidad de systemd.

Es **idempotente**: se puede volver a correr sin romper nada. No pisa un `.env`
que ya exista ni resiembra una base que ya tenga roles.

Al terminar, el backend responde en `http://<ip-lan>:8080`, pero **el panel
todavía no sirve**: falta la red.

### Si querés controlar la base

```bash
DB_NAME=vpscp DB_USER=vpscp DB_PASSWORD='la-que-quieras' sudo -E ./deploy/install.sh
```

---

## 3. La red del host (modo proveedor)

Esta es la parte que el instalador no hace. Son cuatro piezas y **el orden
importa**.

> Todo este paso, y el 4, describen la topología de un **proveedor**: túnel,
> IPv4 públicas ruteadas, marcado y tabla propia. Para un hipervisor de casa,
> saltá al **[3L](#3l-alternativa-la-red-en-modo-laboratorio)**.

### 3.1 El túnel WireGuard

`/etc/wireguard/wg0.conf` (no está en el repo: contiene la clave privada). Lo
esencial:

```ini
[Interface]
PrivateKey = <la-tuya>
Address    = 10.0.0.2/30
MTU        = 1420

# Tabla de ruteo propia para el tráfico marcado. Ver 3.3.
PostUp = ip rule add fwmark 0x1 lookup 100 || true
PostUp = ip route add default dev wg0 table 100 mtu 1400 advmss 1360 || true

# Una ruta /32 por cada IP pública, apuntando al bridge de las VMs.
PostUp = ip route add 203.0.113.10/32 dev wanip || true
PostUp = ip route add 203.0.113.11/32 dev wanip || true

[Peer]
PublicKey  = <la-del-otro-extremo>
Endpoint   = <host>:<puerto>
AllowedIPs = 0.0.0.0/0
```

> **El MTU 1400 no es negociable.** `wg0` tolera 1420, pero el camino real de
> este túnel no admite más de 1400, y el clamp de MSS tiene que estar en 1360.
> Con valores más altos los segmentos grandes se pierden **solo en algunos
> caminos**: el síntoma es "anda desde algunos lados y desde otros no", que es de
> los más difíciles de diagnosticar. Y si además el host descarta el ICMP,
> PMTUD no puede corregirlo y queda un agujero negro.

El clamp tiene que cubrir **el reenvío y lo que origina el propio host**:

```bash
iptables -t mangle -A FORWARD     -o wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360
iptables -t mangle -A POSTROUTING -o wg0 -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --set-mss 1360
```

Verificación (tiene que decir `mss 1360`):

```bash
tcpdump -ni wg0 'tcp[tcpflags] & tcp-syn != 0' -c 5
```

### 3.2 Los bridges

```bash
cp deploy/network/interfaces.d-wanip /etc/network/interfaces.d/wanip
cp deploy/network/interfaces.d-vmlan /etc/network/interfaces.d/vmlan
ifup wanip && ifup vmlan
```

- **`wanip`** — VMs con IP pública dedicada. Gateway `10.0.0.3/32`.
- **`vmlan`** — VMs con IP privada, **el modo por defecto**. `172.20.0.1/24`.

Los dos con `bridge-ports none`: no hay placa física detrás, solo las `vnetX` de
las VMs.

> **`vmlan` va a figurar `DOWN`/`NO-CARRIER` y eso es normal.** Un bridge sin
> ningún puerto miembro no tiene portadora; levanta solo cuando se le cuelga la
> primera VM. No hay nada que arreglar.

### 3.3 Marcado y tabla de ruteo

El tráfico que sale de las VMs tiene que salir por el túnel, no por la ruta por
defecto del host. Eso se hace marcándolo y mandándolo a una tabla propia:

```bash
ip rule add fwmark 0x1 lookup 100
ip route add default dev wg0 table 100 mtu 1400 advmss 1360
```

La marca la pone el propio panel (cadena `premark` de la tabla `inet vpscp`).

### 3.4 Aislar el host de las VMs

```bash
iptables -A INPUT -i wanip -j DROP
```

Impide que una VM alcance al host a través del gateway.

> **Consecuencia que hay que conocer**: con esa regla, **cualquier conexión
> originada en el host hacia una VM falla** —ping, curl, ssh—, porque la
> respuesta vuelve por `wanip` y se descarta. Es muy fácil confundirlo con "la VM
> no tiene red" y salir a debuggear un problema que no existe. Para comprobar que
> una VM está viva se usa el qemu-guest-agent o los contadores de nftables, nunca
> un sondeo desde el host.

Y **antes** de esa regla, dejar pasar el ICMP que necesita PMTUD:

```bash
iptables -I INPUT -d <ip-publica-del-panel> -p icmp --icmp-type fragmentation-needed -j ACCEPT
```

### 3.5 Persistir

`iptables-save > /etc/iptables/rules.v4` (con `iptables-persistent`), o repetir
las reglas en los `PostUp` de `wg0.conf`. Sin esto se pierden al reiniciar.

---

## 3L. Alternativa: la red en modo laboratorio

Esto **reemplaza a los pasos 3 y 4** cuando el panel corre sobre tu red privada:
un hipervisor en casa, sin IPs públicas, todo alcanzable desde la LAN. No hay
túnel, no hay pool de direcciones, no hay rutas /32 ni tabla de ruteo aparte.
Solo NAT puro.

### 3L.1 Lo que tiene que ser cierto del host

```bash
ip -br -4 addr          # anotá la interfaz de salida y la IP del host en la LAN
ip route | head -1      # tiene que haber UNA ruta por defecto, la de tu router
```

Dos cosas, y las dos importan:

- **La IP del host en la LAN tiene que ser fija.** Ahí se publican los puertos de
  *todas* las VMs. Si te la cambia el router, el DNAT queda apuntando a una
  dirección que el host ya no tiene y los puertos publicados dejan de responder
  —sin ningún síntoma del lado del panel. Reservala por DHCP en el router, o
  configurala estática.
- **El reenvío de IP tiene que estar encendido.** `deploy/install.sh` ya lo deja
  puesto (`net.ipv4.ip_forward=1`); comprobalo con `sysctl net.ipv4.ip_forward`.

### 3L.2 El bridge de las VMs

Solo hace falta uno, el de NAT. `wanip` no se instala: no hay IPs públicas que
rutear a ningún lado.

```bash
cp deploy/network/interfaces.d-vmlan /etc/network/interfaces.d/vmlan
```

**Editá el MTU antes de levantarlo.** El archivo trae `mtu 1400`, que viene
impuesto por el túnel WireGuard del modo proveedor. Sin túnel debajo, el valor
correcto es el de una Ethernet normal:

```
	mtu 1500
```

Y después:

```bash
ifup vmlan
ip -br addr show vmlan     # 172.20.0.1/24, DOWN hasta que haya una VM: es normal
```

> **El seed va a crear igual la fila del bridge `wanip`**, porque corre antes de
> que exista un modo elegido. No hay nada que arreglar: en el panel figura con la
> interfaz ausente y en modo laboratorio no se le genera ninguna regla. Si te
> molesta verla, se puede borrar desde **Administración → Bridges de red**.

El mismo número tiene que quedar en la fila del bridge en la base, que es de
donde lo saca el aprovisionamiento de cada VM: **Administración → Bridges de red → `vmlan` →
editar → MTU 1500**. Si los dos no coinciden, el huésped se configura con un MTU
que su bridge no soporta y las conexiones se cuelgan a mitad de una transferencia
—solo desde algunas redes, que es el síntoma más difícil de rastrear.

La subred `172.20.0.0/24` no es obligatoria: podés usar cualquier RFC1918 que
**no** se superponga con la de tu casa. Si la cambiás, tienen que coincidir tres
cosas —el archivo de `interfaces.d`, `subnet_cidr` y `gateway_ip` de la fila
`vmlan` en el panel.

> No hace falta ni el marcado (`ip rule ... fwmark`) ni la tabla 100: el host
> tiene una sola ruta por defecto y es la correcta. El panel tampoco las genera
> en este modo —su cadena `premark` queda vacía a propósito.

### 3L.3 Encender el modo en el panel

Con el backend arriba y el primer superadmin creado (paso 6), entrá a
**Administración → Ajustes → Modo de operación** y poné:

| Campo | Qué va |
|---|---|
| Modo | **Laboratorio (red privada)** |
| Interfaz por la que sale el servidor | La NIC de la LAN, ej. `eno1`. El desplegable la ofrece con sus IPs. |
| Dirección del servidor en tu red | La IP fija del host, ej. `192.168.1.50`. **Tiene que ser una IP**: va literal adentro de una regla de nftables, que no sabe resolver nombres. |
| Dirección desde internet | *(opcional)* un dominio o un DDNS, ej. `casa.duckdns.org`. Es lo que el panel le muestra a quien **no** está en tu red. |
| Redes de confianza | *(opcional)* tu LAN, ej. `192.168.1.0/24` |
| Puertos del servidor a no entregar | *(opcional)* los de tus otros servicios, ej. `8096, 32400` |
| Dirección a la que se conectan los clientes VPN | Tu DDNS, ej. `casa.duckdns.org` |

Los dos primeros son **obligatorios**: sin la interfaz de salida las máquinas se
quedan sin internet, y sin la dirección de publicación no hay dónde publicarles
un puerto. El panel no acepta el cambio sin ellos.

**«Dirección del servidor» y «desde internet» son dos cosas y hacen falta las
dos.** La primera es donde el firewall recibe de verdad; la segunda es lo que se
le dice a una persona. Desde tu propia casa el nombre público suele **no**
funcionar —el router típico no hace NAT loopback— y desde afuera la dirección de
la LAN no funciona nunca, así que el panel muestra las dos etiquetadas. Cargar la
segunda no publica nada por su cuenta: los puertos igual hay que reenviarlos en
tu router, y **el panel no mantiene el registro DDNS** —lo actualiza tu router o
el cliente que ya tengas—.

Al guardar, el firewall se regenera entero y la respuesta trae los avisos de lo
que el panel no puede arreglar solo (una interfaz que no existe, una dirección
que no está puesta, VMs que quedaron con IP pública de un modo anterior).

Lo mismo por API, si preferís:

```bash
curl -X PUT https://<api>/api/network/mode \
  -H 'Authorization: Bearer <token>' -H 'Content-Type: application/json' \
  -d '{"operation_mode":"homelab","uplink_interface":"eno1","publish_address":"192.168.1.50","public_hostname":"casa.duckdns.org","trusted_cidrs":"192.168.1.0/24"}'
```

### 3L.4 Cómo se llega a las VMs

Cuatro caminos, y ninguno necesita una IP pública:

1. **La consola del panel** —la gráfica y la terminal serie—, que anda aunque la VM no
   tenga red. Es la que siempre funciona.
2. **Los puertos publicados**, que salen en `<dirección del servidor>:<puerto>`.
   El de acceso (22/3389) se crea solo al dar de alta la VM, en un puerto alto
   sorteado: como todas las máquinas publican sobre la misma dirección, el 22 le
   puede tocar a una sola, y el sorteo es lo que le da a cada una el suyo.
3. **Una dirección de tu red para esa VM sola** (§3L.4b). Ahí deja de compartir
   la del servidor: publica sobre la suya, y dos máquinas pueden tener las dos el
   443.
4. **La VPN**, o una red de confianza, que llegan a la máquina entera.

**Para llegar desde internet** —si querés— el paso es tuyo y está en tu router:
reenviá ese mismo puerto hacia la dirección del servidor. El panel
deliberadamente no administra el router de nadie. Cargá en «Dirección desde
internet» tu dominio o tu DDNS y el panel se lo va a mostrar a tus usuarios en
vez de la IP privada, que desde afuera no le sirve a nadie.

### 3L.4b Opcional: una dirección de tu red por VM

Con el pool cargado con direcciones de tu propia LAN, una VM puede tener la suya
en vez de compartir la del servidor. Se pide igual que una IP dedicada en modo
proveedor, y se cobra con el mismo precio por IP pública.

Cargalas en **Administración → Direcciones de tu red**. Antes de aceptar cada
una, el panel **pregunta por ARP si ya hay alguien usándola** y se niega si
contesta alguien, diciendo qué MAC respondió: una dirección duplicada en una red
doméstica rompe el aparato que ya la tenía, y el síntoma —internet que va y viene
en un teléfono— no se parece en nada a su causa.

> **Reservá el rango en tu router.** El chequeo de arriba es una foto del
> momento: si el rango que le diste al panel sigue dentro del DHCP de tu router,
> algún día se lo va a dar a otro aparato y van a chocar igual. Sacá ese rango
> del que reparte tu router.

Al cargar una, el servidor la **toma en su placa de la LAN** (`ip addr add
<ip>/32 dev <NIC>`) para responder su ARP; sin eso nadie la encontraría. Se
aplica en caliente y **no se persiste sola**: agregala a la configuración de red
del servidor si querés que sobreviva a un reinicio. El panel te lo recuerda al
guardar.

Tener dirección propia **no abre la VM**: sigue con su `default-deny` y se
alcanzan los puertos que le publiques, igual que con una IP dedicada de
proveedor. Su tráfico sigue pasando entero por el firewall del panel.

**Para que una red de confianza funcione** hace falta algo más, y es lo que casi
siempre falta: tu router necesita una **ruta hacia la subred de las VMs**.

```
Destino 172.20.0.0/24  →  Gateway 192.168.1.50   (la IP del servidor)
```

Sin esa ruta, los equipos de la casa mandan ese tráfico a su gateway por defecto
y no llega nunca. Si tu router no permite rutas estáticas, la alternativa es
agregarla a mano en cada equipo (`ip route add 172.20.0.0/24 via 192.168.1.50`),
o directamente no usar redes de confianza y entrar por puertos publicados y VPN.

> **No hay NAT loopback.** Desde adentro de una VM no se llega a otra por
> `<dirección del servidor>:<puerto>`: la respuesta sale con la IP privada, que
> no es a la que el cliente escribió. Es el mismo comportamiento de cualquier
> router hogareño. Entre máquinas propias se usa la IP privada directamente, que
> el firewall ya permite.

### 3L.4c Opcional: aislar el host de las VMs

En modo proveedor, el paso 3.4 pone `iptables -A INPUT -i wanip -j DROP` para que
una VM no pueda hablarle al host. En laboratorio **esa regla no existe**, así que
una VM del bridge alcanza los servicios del servidor: el panel en el 8080, el
SSH, y lo que tengas corriendo ahí.

Para un laboratorio propio suele estar bien —son máquinas tuyas—, y por eso el
panel no lo decide por vos. Si vas a darle VMs a alguien más, o vas a probar
software que no controlás, cerralo:

```bash
# Dejar pasar el DNS y el gateway, cerrar el resto de los servicios del host
iptables -A INPUT -i vmlan -p udp --dport 53 -j ACCEPT
iptables -A INPUT -i vmlan -p icmp -j ACCEPT
iptables -A INPUT -i vmlan -j DROP
```

Es una regla del **host**, en `ip filter`: el panel administra su propia tabla
(`inet vpscp`) y deliberadamente no escribe en esa. Acordate de persistirla
(`iptables-save > /etc/iptables/rules.v4`).

> Consecuencia que hay que conocer, la misma que en modo proveedor: con esa regla
> puesta, **cualquier conexión originada en el host hacia una VM falla** —ping,
> curl, ssh—, porque la respuesta vuelve por `vmlan` y se descarta. Es muy fácil
> confundirlo con «la VM no tiene red». Para saber si una VM está viva se usa el
> qemu-guest-agent o los contadores de nftables.

### 3L.5 Verificación

```bash
# 1. La tabla del panel tiene masquerade y NINGÚN snat a una pública
nft list table inet vpscp | grep -E 'masquerade|snat'

# 2. La cadena premark quedó vacía (no hay tabla de ruteo alternativa)
nft list chain inet vpscp premark

# 3. Los puertos publicados apuntan a la dirección del servidor
nft list chain inet vpscp prerouting
```

Después, desde el panel: crear una VM, y desde su consola `curl -s ifconfig.me`
tiene que devolver **la IP pública de tu casa** —la que te dio tu proveedor de
internet—, no una del panel. Y desde otra máquina de la LAN, conectarse al puerto
de acceso que muestra el detalle de la VM.

### 3L.6 nginx y certificados en una red privada

El paso 5 asume dos dominios públicos con Let's Encrypt. En una red privada tenés
tres opciones, de menor a mayor esfuerzo:

- **Nada.** Entrar por `http://<ip-del-host>:8080` (el backend) y publicar el
  frontend con nginx en el 80 sin TLS. Alcanza para un laboratorio, y es lo que
  deja `deploy/install.sh` por defecto. En `.env`: `CORS_ORIGINS` con esa misma
  dirección, y `PANEL_PUBLIC_URL` apuntando ahí —de esa variable salen los
  enlaces de los correos, así que sin ella el registro y el «olvidé mi
  contraseña» mandan enlaces que no abren.
- **Un dominio real apuntando a una IP privada.** Un registro `A` hacia
  `192.168.1.50` y un certificado por **DNS-01** (certbot con el plugin de tu
  proveedor de DNS): da HTTPS válido sin exponer nada a internet.
- **Una CA propia** (`mkcert`) instalada en los equipos de la casa.

Lo que **no** funciona es el desafío HTTP-01 de Let's Encrypt: necesita que el
mundo alcance el puerto 80 del host, que es justo lo que este modo no hace.

---

## 4. Cargar las IPs públicas al pool

> Solo en **modo proveedor**. En modo laboratorio no hay pool: el panel rechaza
> las escrituras sobre `ip_pool` y el ítem «IPs públicas» ni siquiera aparece en
> el menú. Lo que ya esté cargado queda guardado por si se vuelve a proveedor.

El panel reparte las IPs que estén en la tabla `ip_pool`.

```bash
cd /opt/vpscp/backend
node scripts/import-ips.js --from-wireguard          # muestra qué haría
node scripts/import-ips.js --from-wireguard --apply  # escribe
```

También acepta `--ips 1.2.3.4,5.6.7.8`, `--from-file archivo.txt` y
`--from-routes`. Es **puramente aditivo**: nunca borra ni modifica lo que ya
está, así que una IP dada de baja desde el panel no reaparece.

**Una de las IPs queda reservada como salida NAT compartida** (la que sale de
`network_bridges.nat_gateway_ip`, `38.244.199.186` en el seed original). Hay que
cambiarla por una tuya:

```sql
UPDATE network_bridges SET nat_gateway_ip = '<tu-ip>' WHERE name = 'vmlan';
UPDATE ip_pool SET status = 'reserved',
       notes = 'nat_shared_gateway: salida NAT compartida, no asignar a una VM'
 WHERE ip_address = '<tu-ip>';
```

Y después `POST /api/network/resync` para que el firewall la tome.

---

## 5. nginx y certificados

```bash
cp deploy/nginx/panel.conf.example /etc/nginx/sites-available/panel
cp deploy/nginx/api.conf.example   /etc/nginx/sites-available/api
# editar server_name y el proxy_pass (la IP de la LAN) en los dos
ln -s /etc/nginx/sites-available/panel /etc/nginx/sites-enabled/
ln -s /etc/nginx/sites-available/api   /etc/nginx/sites-enabled/
nginx -t && systemctl reload nginx

apt-get install -y certbot python3-certbot-nginx
certbot --nginx -d panel.ejemplo.com -d api.ejemplo.com
```

**Si hay un CDN adelante (Cloudflare), falta un paso**, o todo el tráfico público
llega con la misma IP —la del edge— y el rate limit de login se vuelve un cupo
global compartido por todos:

```bash
deploy/nginx/cloudflare-realip.sh && systemctl reload nginx
```

Se comprueba con un login fallido y `SELECT source_ip FROM audit_log ORDER BY id
DESC LIMIT 1`: tiene que ser la IP pública real del cliente. Si aparece una IP de
Cloudflare, la lista de rangos quedó vieja y hay que volver a correr el script.

Después hay que hacer coincidir tres cosas o el panel carga y no muestra nada:

1. `frontend/.env.production` → `VITE_API_BASE_URL=https://api.ejemplo.com/api`
2. `backend/.env` → `CORS_ORIGINS=https://panel.ejemplo.com`
3. Recompilar y publicar el frontend (paso 7).

> Si el panel se ve pero ninguna pantalla carga datos, casi siempre es esto: el
> navegador está bloqueando las llamadas por CORS. Se confirma en la consola del
> navegador, no en los logs del backend —que ni se entera—.

---

## 6. El primer usuario

Todos los ABMs exigen estar autenticado, así que el primer superadministrador se
crea por fuera:

```bash
cd /opt/vpscp/backend
node scripts/create-admin.js --email vos@ejemplo.com
```

Imprime una contraseña al azar **una sola vez**: la base guarda solo el hash.
Con `--password` se elige a mano. Reejecutarlo sobre un email que ya existe le
cambia la contraseña y lo asciende a superadmin, que es la salida si alguien se
queda afuera.

---

## 7. Plantillas de sistema operativo

El panel clona VMs a partir de imágenes `.qcow2` en
`/var/lib/libvirt/templates`. El porqué de cada decisión está en
**`docs/plantillas.md`**.

**Armar plantillas nuevas se hace desde el panel**, sin consola del host: se
instala el sistema en una VM vacía por la consola web, se aprieta *Preparar para
plantilla* y después *Publicar*. Para Windows 10/11/Server hay además
*Plantillas → Armar Windows*, que lo instala desatendido. Ver
`docs/plantillas.md` §0.

Ese camino necesita cuatro herramientas del host —`libguestfs-tools`,
`genisoimage`, `wimtools` y `libxml2-utils`— que `deploy/install.sh` instala
desde el 2026-08-20. **En una instalación anterior a esa fecha hay que
agregarlas a mano**, y conviene hacerlo aunque no vayas a armar plantillas:
`libguestfs-tools` es lo que usa el panel para ponerle la contraseña a un
Windows recién clonado, y sin él esas VMs se entregan sin credencial sin que
nada lo diga.

```bash
sudo apt-get install -y libguestfs-tools genisoimage wimtools libxml2-utils
``` Para el kit de Windows hace falta además correr una
vez `sudo ./templates/fetch-payload.sh`, que baja el instalador de
cloudbase-init y el ISO de drivers virtio (no están versionados: son binarios de
terceros, pesados y con su propia cadencia).

Lo mínimo para arrancar con una plantilla ya hecha, sin armar nada:

```bash
cd /var/lib/libvirt/templates
curl -LO https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img
mv noble-server-cloudimg-amd64.img ubuntu-24.04.qcow2
```

Y darla de alta desde el panel (Plantillas → Crear) o por `POST /api/templates`.

### 7.b Biblioteca de ISOs (para las VMs vacías)

Aparte de las plantillas, un administrador puede crear una **VM vacía** e instalarle un sistema a
mano desde un ISO. Esos ISOs viven en `ISOS_PATH` —por defecto `/var/lib/libvirt/isos`— y el panel
**solo lee** de ahí: se copian por `scp` y aparecen solos en el selector.

```bash
install -d -o libvirt-qemu -g libvirt-qemu /var/lib/libvirt/isos
# y copiar ahí los .iso que quieras ofrecer
```

Los archivos tienen que ser **legibles por el usuario de QEMU** (`libvirt-qemu`). No hace falta
registrar nada en la base ni reiniciar el panel.

> **Si vas a instalar Windows, el ISO de virtio-win no es opcional.**
>
> El disco de las VMs es **virtio**, que es el rápido, y el instalador de Windows **no lo ve**: llega
> a la pantalla de particionado y dice *«no se encontraron unidades»*. Los drivers vienen en un ISO
> aparte:
>
> ```bash
> cd /var/lib/libvirt/isos
> curl -LO https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/stable-virtio/virtio-win.iso
> # renombralo con la version, p.ej. virtio-win-0.1.285.iso
> ```
>
> El panel se lo monta **solo** a las VMs vacías, como segunda unidad (`sdd`), además del instalador
> (`sdc`). Con las dos a la vez no hay que expulsar una para cargar la otra: en la pantalla sin
> unidades se elige «Cargar controlador» y se apunta a la segunda.
>
> Cuál archivo usa lo decide el servidor: **el `virtio-win*` de nombre más alto** del directorio, así
> que al bajar una versión nueva no hay que tocar ninguna configuración. `GET /api/host/isos`
> devuelve cuál quedó elegido, y la pantalla de montaje **avisa en amarillo si no hay ninguno**.

---

## 8. Publicar cambios del frontend

```bash
cd /opt/vpscp/frontend
npm run build
rsync -a --delete dist/ /var/www/vpscp-frontend/
```

> **El `--delete` no es opcional.** Con `cp -a` los bundles de cada despliegue
> anterior quedan para siempre —los nombres llevan hash—, y un `grep` sobre el
> directorio servido pasa a dar positivo sobre código muerto, que es justo la
> comprobación que uno hace para verificar un deploy. Ver el README.

> **Compilar no publica.** `npm run build` deja el resultado en `dist/`; si no se
> copia, el panel sigue sirviendo el build viejo **sin ningún síntoma** —no hay
> error, simplemente no se ven los cambios—. Se verifica que el hash coincida:
> ```bash
> grep -o 'assets/index-[A-Za-z0-9_-]*\.js' /var/www/vpscp-frontend/index.html
> grep -o 'assets/index-[A-Za-z0-9_-]*\.js' dist/index.html
> ```

> **Con Cloudflare adelante, comprobar el hash del lado de afuera:**
> ```bash
> curl -s https://vms.luchoxyz97.com/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js'
> ```
> Tiene que coincidir con el de `dist/`. En la configuración actual coincide en el
> acto —el `index.html` sale con `Cache-Control: no-cache` desde nginx y
> Cloudflare no cachea HTML por defecto, se ve en el `cf-cache-status: DYNAMIC`—,
> así que **no hace falta purgar**. Si algún día ese encabezado dice `HIT` y el
> hash quedó atrasado, se purga esa URL desde el dashboard (*Caching →
> Configuration → Purge Custom URL*); los `assets/` llevan hash en el nombre y
> nunca colisionan. Igual conviene recargar con **Ctrl+Shift+R** para el caché del
> navegador.

---

## 8.b Funcionalidades opcionales: correo, captcha y pagos

Tres subsistemas del panel están **apagados hasta que se los configura**, y los
tres siguen el mismo criterio: sin las variables no existen —ni se muestran en
la interfaz ni se cargan del lado del servidor— y el panel arranca igual. Ese
trato es deliberado: un `required()` en cualquiera de ellos dejaría todo el
panel sin levantar por una funcionalidad que quizá ni se use.

| Qué | Variables en `backend/.env` | Sin configurar |
|---|---|---|
| Correo saliente | `SMTP_HOST`, `MAIL_FROM` (+ usuario/clave si el relay los pide) | El registro público no se ofrece y no se manda ningún aviso |
| Anti-bots | `RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY` | Los formularios públicos sólo tienen el límite por IP |
| Recarga de saldo | `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET`, `API_PUBLIC_URL` | La compra de créditos no aparece; el canje de códigos sí |

Los tres se diagnostican desde el panel: **Ajustes** muestra el estado efectivo
de correo y captcha (incluido *por qué* algo no está funcionando), y **Planes →
Compra de créditos** el de la pasarela.

Después de tocar el `.env` hay que reiniciar: `sudo systemctl restart vpscp-backend`.

Los pasos concretos de cada uno —de dónde salen las claves, qué URL configurar
en Mercado Pago y qué hacer con Cloudflare— están en el README, en las secciones
«Anti-bots» y «Recarga de saldo».

### Capacidad del host

Los topes de vCPU, memoria y disco se siembran con la migración y **están
calculados para el host de este proyecto** (32 hilos, 186 GiB, 3,6 TB). En una
instalación sobre otra máquina hay que revisarlos en **Ajustes → Capacidad**, que
muestra el hierro real al lado de cada tope justamente para eso.

Dos cosas a mirar antes de subir un tope:

- **La memoria no se sobresuscribe si no hay swap.** Vender RAM que no existe
  hace que el OOM killer mate un `qemu`, o sea la VM de un cliente. Si se sube
  `max_memory_mb` por encima de la RAM física, hay que agregar swap primero.
- **El disco tiene dos topes y hacen falta los dos**, porque los qcow2 se clonan
  con backing file y lo prometido siempre supera a lo ocupado. Ver el README.

### Cuentas de prueba

Toda cuenta nace de prueba y deja de serlo con el primer pago aprobado por la
pasarela. Los dos límites que la acotan se siembran con la migración y se ajustan
en **Ajustes → Cuentas de prueba**:

| Ajuste | Default | `0` significa |
|---|---|---|
| `trial_max_vms` | 1 | sin tope de cantidad |
| `trial_delete_after_hours` | 24 | no borrar nunca |

El plazo se cuenta **desde que la VM queda suspendida por falta de saldo**, no
desde que se creó, y al vencerse la VM se **elimina con su disco**. Es la única
acción destructiva automática del panel, así que conviene decidir el número antes
de abrir el registro. En `0` no se borra nada, con la contrapartida de que los
discos abandonados se acumulan hasta que alguien los saque a mano.

El tercer límite es por plan: **qué planes puede elegir una cuenta de prueba**
(`plans.trial_allowed`, en la pantalla de Planes). El seed de una instalación
nueva deja habilitados «Básico» y «Estándar» y vedados «Avanzado» y «Alto
rendimiento» — un trial en el plan más grande se lleva 8 vCPU, así que con seis
cuentas el servidor está lleno sin que nadie haya pagado.

> Ojo con el orden: el seed es idempotente **por nombre de plan**, así que sobre
> una base que ya tiene el catálogo cargado no cambia nada. Si venís de una
> instalación anterior, los planes existentes quedan habilitados para trials
> (el `DEFAULT` de la columna) hasta que los apagues desde la pantalla.

La cadencia del barrido es `TRIAL_SWEEP_INTERVAL_MS` (1 h). En `0` se apaga, y es
el freno de mano de una emergencia: distinto de poner el plazo en 0, que impide
fijar fechas nuevas pero no cancela las ya escritas.

## 9. Verificación de punta a punta

```bash
# 1. Servicios
systemctl is-active vpscp-backend mariadb libvirtd nginx

# 2. La API contesta y sabe cómo se llama el panel
curl -s http://<ip-lan>:8080/api/settings/public

# 3. El firewall del panel está aplicado
nft list table inet vpscp | head

# 4. Los bridges existen (vmlan puede estar DOWN: es normal sin VMs)
ip -br link show wanip vmlan

# 5. El túnel pasa tráfico
ping -c2 -I wg0 1.1.1.1
```

> En **modo laboratorio** los pasos 4 y 5 de arriba no aplican (no hay `wanip` ni
> túnel). Su verificación equivalente está en **3L.5**.

Después, desde el panel: crear una VM **sin** tildar «IP pública dedicada» (el
modo por defecto) y comprobar que sale a internet. Desde su consola:

```bash
curl -s ifconfig.me     # tiene que devolver la IP de salida NAT compartida
```

Si eso funciona, la cadena entera está bien: libvirt, el bridge, el SNAT, la
marca, la tabla 100 y el túnel.

---

## Si formateás la máquina

**Antes**, con el sistema todavía vivo:

```bash
sudo ./deploy/backup.sh
# queda en /var/backups/vpscp/<fecha>/ — copialo AFUERA del host
```

Respalda la base entera, `backend/.env`, la configuración de red (incluido
`wg0.conf`) y el XML de cada dominio. **No** respalda los discos `.qcow2`: son
cientos de GB y su respaldo es un problema aparte. Si los querés conservar,
copiá `/var/lib/libvirt/images` por tu cuenta.

**Después**, sobre la máquina nueva:

```bash
git clone <url-del-repo> /opt/vpscp
cd /opt/vpscp
sudo ./deploy/install.sh
sudo ./deploy/restore.sh /ruta/al/respaldo/<fecha>
```

`restore.sh` repone el `.env` **primero** —de ahí salen las credenciales y los
secretos JWT originales, sin los cuales todas las sesiones guardadas dejarían de
valer—, recrea el usuario de MariaDB con esa misma contraseña, importa el volcado
y aplica las migraciones que falten por si el respaldo es de una versión más
vieja.

La red **no** se restaura sola, a propósito: pisar `/etc/network/interfaces` de
una máquina que ya tiene red es la forma más rápida de perder el acceso al host.
Los archivos quedan en `<respaldo>/red/` para copiar a mano.

Si los discos siguen ahí, las VMs se redefinen con:

```bash
for f in <respaldo>/libvirt/*.xml; do virsh define "$f"; done
```

Y al final, reconciliar el firewall contra la base:

```bash
curl -X POST https://api.ejemplo.com/api/network/resync -H "Authorization: Bearer <token>"
```

---

## Problemas frecuentes

**El backend no arranca.** `journalctl -u vpscp-backend -n 50`. Casi siempre es
una variable obligatoria vacía en `.env` (`DB_USER`, `DB_PASSWORD`, `DB_NAME`,
`JWT_SECRET`): el proceso muere al arrancar y dice cuál falta.

**El panel carga pero ninguna pantalla trae datos.** CORS. `CORS_ORIGINS` tiene
que incluir el dominio exacto del panel, con esquema y sin barra final.

**Una VM no tiene red.** En este orden:
1. ¿La interfaz está en el bridge correcto? `virsh domiflist <vm>`
2. ¿El huésped tiene la IP puesta? `virsh qemu-agent-command <vm> '{"execute":"guest-network-get-interfaces"}'`
3. Si no la tiene, el panel la reconcilia al encender. Apagar y encender desde el
   panel dispara esa reconciliación.
4. **Nunca** hagas ping desde el host: siempre falla por la regla del punto 3.4.

### En modo laboratorio

**Las VMs no salen a internet.** Casi siempre es la interfaz de salida mal
cargada: `nft list chain inet vpscp postrouting` tiene que decir
`oifname "<tu-nic>" masquerade`, y ese nombre tiene que existir
(`ip -br link show <tu-nic>`). Un nombre mal tipeado no falla al guardar. Después,
`sysctl net.ipv4.ip_forward` tiene que dar 1.

**Un puerto publicado no responde.** En orden:
1. `nft list chain inet vpscp prerouting` — ¿la regla apunta a la dirección
   correcta? Si el router te cambió la IP del host, ahí se ve.
2. `ip -br -4 addr` — ¿el host todavía tiene esa dirección?
3. ¿Hay un servicio escuchando adentro de la VM en el puerto privado?

**Un puerto no se deja publicar y dice que ya lo usa otra máquina.** Es correcto:
todas las máquinas publican sobre la misma dirección, así que cada puerto es de
una sola. Elegí otro número, o cerrá el de la otra máquina.

**Desde la LAN no llego a la IP privada de una VM** aunque cargué la red de
confianza. Falta la ruta en el router: ver 3L.4. Comprobalo con
`ip route get 172.20.0.10` desde el equipo de la casa —si sale por el gateway por
defecto en vez de por la IP del servidor, es eso.

**Los `.conf` de la VPN traen un endpoint que no existe.** El campo «Dirección a
la que se conectan los clientes VPN» del modo de operación está vacío y cae al
`VPN_ENDPOINT_HOST` del `.env`, que es la IP pública del proveedor. Cargá ahí tu
DDNS y volvé a bajar los archivos: se regeneran a pedido, no se guardan.

**Las VMs NAT se ven entre sí cuando no deberían.** Falta el aislamiento de
puerto. `bridge -d link show dev <vnetX> | grep isolated` tiene que decir
`isolated on`. El reconcile periódico lo audita y avisa en el log del backend.

**El cobro no corre.** `journalctl -u vpscp-backend | grep billing`. Debería
aparecer una línea por minuto.

**Un armado de plantilla se quedó clavado.** `journalctl -u vpscp-backend | grep
plantilla`. Si el backend se reinició en el medio, la fila pasa sola a `error` al
arrancar y su `.parcial` se borra; si en cambio dice «pasó las 2 horas», la
instalación de Windows se plantó y la VM de armado quedó encendida a propósito —
entrá por su consola para ver en qué pantalla está. Los dos plantones conocidos
están tabulados en `templates/README.md`.

**Las VMs de prueba no se borran.** `journalctl -u vpscp-backend | grep trial`.
El barrido solo loguea cuando borró algo, así que el silencio es normal. Si hay
VMs que deberían haber vencido, revisar en ese orden: que
`trial_delete_after_hours` no esté en 0, que `TRIAL_SWEEP_INTERVAL_MS` tampoco,
que la VM tenga `created_by_trial = 1` **y** `trial_delete_after` en el pasado, y
que siga `admin_suspended` — una recarga la reanima y le borra la fecha, que es
el comportamiento buscado.

---

## Documentación relacionada

| Tema | Dónde |
|---|---|
| Arquitectura, decisiones y modelo de red | `README.md` |
| Modo de operación (proveedor / laboratorio) | `README.md` §«Modo de operación» · manual del panel §«Modo de operación» |
| Firewall, NAT y deny-by-default | `docs/runbook-network.md` |
| Cómo armar plantillas qcow2 | `docs/plantillas.md` (§0: desde el panel) |
| Referencia de la API | `docs/api.md` |
