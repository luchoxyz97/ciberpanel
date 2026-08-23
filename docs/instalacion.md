# Instalación del panel en una máquina nueva

Cómo dejar el panel andando desde cero, y cómo volver a levantarlo si se formatea
el host. Está escrito para hacerse en orden: cada paso da por hecho el anterior.

> **Lo que más cuesta no es el panel, es la red.** Instalar el software son cinco
> minutos con `deploy/install.sh`. Lo que lleva tiempo —y lo que rompe todo si
> queda mal— es el túnel, los bridges y las rutas. Por eso la sección de red es
> la más larga y el instalador deliberadamente no la toca.

> **La red del ciber es una sola regla**, y eso simplifica el paso 3 enormemente
> respecto de lo que era en el panel de hosting: no hay pool de direcciones, ni
> rutas `/32` por VM, ni puertos publicados. Hace falta un bridge y una salida a
> internet.

---

## 0. Antes de empezar

**Hardware y sistema.** Debian 13 sobre una máquina con virtualización por
hardware (`egrep -c '(vmx|svm)' /proc/cpuinfo` tiene que dar > 0). El host
original tiene 32 cores, 190 GB de RAM y 3,6 TB de disco; el panel funciona con
mucho menos, pero cada VM consume de ahí.

**Qué hace falta tener a mano:**

| | Para qué |
|---|---|
| Una salida a internet para las VMs | Puede ser la del propio host. Acá es un túnel WireGuard, pero no tiene por qué serlo |
| Una dirección pública para el panel | Sólo para el panel y la API. **Ninguna VM recibe una** |
| Dos dominios (panel y API) | Certificados y CORS |
| Acceso root | libvirt, nftables y la red del host |
| Una IP fija para el servidor en tu LAN | Ahí escucha el backend |

Si no tenés la salida todavía, el panel igual instala y arranca: lo que no va a
funcionar es internet adentro de las VMs. Se puede posponer.

---

## 1. Traer el código

```bash
apt-get update && apt-get install -y git
git clone <url-del-repo> /opt/cibercp
cd /opt/cibercp
```

La ruta `/opt/cibercp` no es obligatoria —el instalador se adapta a donde esté el
repo— pero es la que aparece en toda la documentación.

---

## 2. Instalar

```bash
sudo ./deploy/install.sh
```

Hace, en este orden: paquetes (KVM, libvirt, MariaDB, nftables, nginx, Node 22),
`ip_forward`, base de datos con usuario y contraseña al azar, `backend/.env` con
secretos JWT generados, migraciones, seeds, build del frontend a
`/var/www/cibercp-frontend`, directorios de libvirt y la unidad de systemd.

Es **idempotente**: se puede volver a correr sin romper nada. No pisa un `.env`
que ya exista ni resiembra una base que ya tenga roles.

Al terminar, el backend responde en `http://<ip-lan>:8081`, pero **el panel
todavía no sirve**: falta la red.

### Si querés controlar la base

```bash
DB_NAME=cibercp DB_USER=cibercp DB_PASSWORD='la-que-quieras' sudo -E ./deploy/install.sh
```

---

## 3. La red del host (modo proveedor)

Esta es la parte que el instalador no hace. Son cuatro piezas y **el orden
importa**.

> Todo este paso, y el 4, describen la topología de un **proveedor**: túnel,
> IPv4 públicas ruteadas, marcado y tabla propia. Para un hipervisor de casa,
> saltá al **la sección de red**.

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
cp deploy/network/interfaces.d-ciberlan /etc/network/interfaces.d/ciberlan
ifup ciberlan
```

- **`ciberlan`** — el único. `172.21.0.1/24`, MTU 1400.

Los dos con `bridge-ports none`: no hay placa física detrás, solo las `vnetX` de
las VMs.

### 3.2.1 TCP para la consola

```bash
cp deploy/network/modules-load.d-tcp_bbr /etc/modules-load.d/tcp_bbr.conf
cp deploy/network/sysctl.d-consola       /etc/sysctl.d/95-cibercp-consola.conf
modprobe tcp_bbr && sysctl --system
```

Dos ajustes, los dos medidos sobre una sesión de consola real contra este host
(RTT ~170 ms a través del túnel y Cloudflare):

- **`tcp_slow_start_after_idle = 0`.** Sin esto el kernel resetea la ventana de
  congestión cada vez que la conexión se queda quieta más de un RTO, y una
  consola remota es exactamente eso: quieta, ráfaga, quieta. Se midió un socket
  con **1,5 MB enviados, cero retransmisiones y `cwnd:10`** — o sea 633 kbps
  sobre un camino que en la misma máquina alcanza los 46 Mbps. No lo limitaba el
  enlace: lo limitaba la ventana, que volvía a cero entre ráfaga y ráfaga.
  Aplica **en el acto, también a las conexiones ya abiertas**.

- **`tcp_congestion_control = bbr`.** Cubic infiere congestión de la pérdida, y
  en un camino largo con buffers grandes eso llega tarde: primero se llenan las
  colas intermedias — o sea sube la latencia — y recién ahí baja la ventana. En
  un stream interactivo la ganancia de BBR no es de throughput sino de latencia
  bajo carga. Aplica sólo a conexiones NUEVAS.

El módulo va aparte y no es opcional: BBR no está compilado en el kernel, y sin
`modules-load.d` el `sysctl.d` falla en silencio y el host arranca en cubic sin
que nada lo diga. `systemd-sysctl.service` corre `After=systemd-modules-load.service`,
así que el orden en el arranque está garantizado.

Para volver atrás: `sysctl -w net.ipv4.tcp_congestion_control=cubic` y borrar el
archivo. No hay estado que migrar.

> **`ciberlan` va a figurar `DOWN`/`NO-CARRIER` y eso es normal.** Un bridge sin
> ningún puerto miembro no tiene portadora; levanta solo cuando se le cuelga la
> primera VM. No hay nada que arreglar.

### 3.3 Marcado y tabla de ruteo

El tráfico que sale de las VMs tiene que salir por el túnel, no por la ruta por
defecto del host. Eso se hace marcándolo y mandándolo a una tabla propia:

```bash
ip rule add fwmark 0x1 lookup 100
ip route add default dev wg0 table 100 mtu 1400 advmss 1360
```

La marca la pone el propio panel (cadena `premark` de la tabla `inet cibercp`).

### 3.4 Aislar el host de las VMs

```bash
iptables -A INPUT -i ciberlan -j DROP
```

Impide que una VM alcance al host a través del gateway.

> **Consecuencia que hay que conocer**: con esa regla, **cualquier conexión
> originada en el host hacia una VM falla** —ping, curl, ssh—, porque la
> respuesta vuelve por `ciberlan` y se descarta. Es muy fácil confundirlo con "la VM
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
cd /opt/cibercp/backend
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
cd /opt/cibercp/frontend
npm run build
rsync -a --delete dist/ /var/www/cibercp-frontend/
```

> **El `--delete` no es opcional.** Con `cp -a` los bundles de cada despliegue
> anterior quedan para siempre —los nombres llevan hash—, y un `grep` sobre el
> directorio servido pasa a dar positivo sobre código muerto, que es justo la
> comprobación que uno hace para verificar un deploy. Ver el README.

> **Compilar no publica.** `npm run build` deja el resultado en `dist/`; si no se
> copia, el panel sigue sirviendo el build viejo **sin ningún síntoma** —no hay
> error, simplemente no se ven los cambios—. Se verifica que el hash coincida:
> ```bash
> grep -o 'assets/index-[A-Za-z0-9_-]*\.js' /var/www/cibercp-frontend/index.html
> grep -o 'assets/index-[A-Za-z0-9_-]*\.js' dist/index.html
> ```

> **Con Cloudflare adelante, comprobar el hash del lado de afuera:**
> ```bash
> curl -s https://vms.luchoxyz97.com/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js'
> ```
> Tiene que coincidir con el de `dist/`. Coincide en el acto **si** el
> `index.html` sale con `Cache-Control: no-cache` desde nginx —y Cloudflare no
> cachea HTML por defecto, se ve en el `cf-cache-status: DYNAMIC`—,
> así que **no hace falta purgar**. Si algún día ese encabezado dice `HIT` y el
> hash quedó atrasado, se purga esa URL desde el dashboard (*Caching →
> Configuration → Purge Custom URL*); los `assets/` llevan hash en el nombre y
> nunca colisionan. Igual conviene recargar con **Ctrl+Shift+R** para el caché del
> navegador.

> **Y comprobar que ese encabezado exista de verdad**, que es de las cosas que un
> manual da por sentadas y el servidor no:
> ```bash
> curl -sI https://vms.luchoxyz97.com/ | grep -i cache-control
> ```
> Tiene que decir `no-cache`. Si no dice nada, nginx manda sólo `Last-Modified` y
> `ETag`, y ahí el navegador aplica su **caché heurística**: se queda con la copia
> que tiene sin ni siquiera preguntar. Como los `assets/` llevan hash, un
> `index.html` viejo sigue pidiendo los chunks viejos, y el panel muestra la
> versión anterior después de cada despliegue **sin ningún error**. Pasó: un
> cambio se reportó como «no está» sobre una pantalla que ya estaba cambiada
> —hash correcto en el servidor, build correcto, y el navegador leyendo otra
> cosa—. La línea está en `deploy/nginx/panel.conf.example`; si el vhost del
> servidor se escribió a mano, revisar que no se haya quedado afuera.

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

Después de tocar el `.env` hay que reiniciar: `sudo systemctl restart cibercp-backend`.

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
systemctl is-active cibercp-backend mariadb libvirtd nginx

# 2. La API contesta y sabe cómo se llama el panel
curl -s http://<ip-lan>:8081/api/settings/public

# 3. El firewall del panel está aplicado
nft list table inet cibercp | head

# 4. El bridge existe (DOWN es normal si no hay ninguna VM colgada)
ip -br link show ciberlan

# 5. El túnel pasa tráfico
ping -c2 -I wg0 1.1.1.1
```

Después, desde el panel: crear una VM y comprobar que sale a internet. Desde su
consola:

```bash
curl -s ifconfig.me     # la dirección de salida del túnel
```

Y la invariante que hay que verificar siempre, con **dos** VMs prendidas: que una
no alcance a la otra.

```bash
ping -c2 172.21.0.<la-otra>     # tiene que fallar
ping -c2 172.21.0.1             # el gateway del host: también
```

Si eso funciona, la cadena entera está bien: libvirt, el bridge, el SNAT, la
marca, la tabla 100 y el túnel.

---

## Si formateás la máquina

**Antes**, con el sistema todavía vivo:

```bash
sudo ./deploy/backup.sh
# queda en /var/backups/cibercp/<fecha>/ — copialo AFUERA del host
```

Respalda la base entera, `backend/.env`, la configuración de red (incluido
`wg0.conf`) y el XML de cada dominio. **No** respalda los discos `.qcow2`: son
cientos de GB y su respaldo es un problema aparte. Si los querés conservar,
copiá `/var/lib/libvirt/images` por tu cuenta.

**Después**, sobre la máquina nueva:

```bash
git clone <url-del-repo> /opt/cibercp
cd /opt/cibercp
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

**El backend no arranca.** `journalctl -u cibercp-backend -n 50`. Casi siempre es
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

### La red del ciber

**Las VMs no salen a internet.** En orden, de más probable a menos:

```bash
nft list table inet cibercp | grep 'salida a internet'  # ¿está la regla de NAT?
ip route show table 100                          # ¿la tabla del túnel tiene default?
ip rule | grep 'fwmark 0x1'                      # ¿la regla que la usa?
sysctl net.ipv4.ip_forward                       # tiene que dar 1
wg show wg0                                      # ¿el túnel está vivo?
```

**Dos VMs se ven entre sí.** Es la única invariante que no se negocia. Casi
siempre es un dominio definido a mano, sin `<port isolated='yes'/>`:

```bash
virsh dumpxml <vm> | grep -A2 '<interface'      # tiene que estar el <port isolated>
nft list chain inet cibercp forward | grep "no alcanza"
```

El `drop` de nftables es el respaldo, no la protección: dos VMs en el mismo
bridge y la misma subred se hablan por el switch virtual sin pasar nunca por
`forward`. Por eso el prefijo que se le inyecta al huésped es `/32` y no `/24`.

**Una dirección recién liberada arrastra conexiones de la sesión anterior.** No
debería: al liberarla se hace `conntrack -D` por origen y por destino, y la
dirección espera 120 s antes de volver a entregarse. Verificar:

```bash
conntrack -L 2>/dev/null | grep 172.21.0.X       # no tiene que quedar nada
```

## Documentación relacionada

| Tema | Dónde |
|---|---|
| Arquitectura, decisiones y modelo de red | `README.md` |
| Firewall, NAT y deny-by-default | `docs/runbook-network.md` |
| Cómo armar plantillas qcow2 | `docs/plantillas.md` (§0: desde el panel) |
| Referencia de la API | `docs/api.md` |
