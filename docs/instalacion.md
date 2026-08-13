# Instalación del panel en una máquina nueva

Cómo dejar el panel andando desde cero, y cómo volver a levantarlo si se formatea
el host. Está escrito para hacerse en orden: cada paso da por hecho el anterior.

> **Lo que más cuesta no es el panel, es la red.** Instalar el software son cinco
> minutos con `deploy/install.sh`. Lo que lleva tiempo —y lo que rompe todo si
> queda mal— es el túnel, los bridges y las rutas. Por eso la sección de red es
> la más larga y el instalador deliberadamente no la toca.

---

## 0. Antes de empezar

**Hardware y sistema.** Debian 13 sobre una máquina con virtualización por
hardware (`egrep -c '(vmx|svm)' /proc/cpuinfo` tiene que dar > 0). El host
original tiene 32 cores, 190 GB de RAM y 3,6 TB de disco; el panel funciona con
mucho menos, pero cada VM consume de ahí.

**Qué hace falta tener a mano:**

| | Para qué |
|---|---|
| Un bloque de IPv4 públicas | Las que el panel reparte a las VMs |
| Un túnel WireGuard hasta donde estén ruteadas esas IPs | Por ahí entra y sale su tráfico |
| Dos dominios (panel y API) | Certificados y CORS |
| Acceso root | libvirt, nftables y la red del host |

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

## 3. La red del host

Esta es la parte que el instalador no hace. Son cuatro piezas y **el orden
importa**.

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

## 4. Cargar las IPs públicas al pool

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
`/var/lib/libvirt/templates`. El instructivo completo para armarlas —incluidas
las de Windows con `sysprep`— está en **`docs/plantillas.md`**.

Lo mínimo para probar:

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

**Las VMs NAT se ven entre sí cuando no deberían.** Falta el aislamiento de
puerto. `bridge -d link show dev <vnetX> | grep isolated` tiene que decir
`isolated on`. El reconcile periódico lo audita y avisa en el log del backend.

**El cobro no corre.** `journalctl -u vpscp-backend | grep billing`. Debería
aparecer una línea por minuto.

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
| Firewall, NAT y deny-by-default | `docs/runbook-network.md` |
| Cómo armar plantillas qcow2 | `docs/plantillas.md` |
| Referencia de la API | `docs/api.md` |
