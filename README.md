# El ciber

Un ciber virtual: se compra tiempo y se recibe una computadora de escritorio,
que se usa **desde el navegador del teléfono**. Cada sesión es una VM de verdad
—KVM sobre este host—, creada al momento y destruida cuando el tiempo se acaba.

Es un **fork** del panel de hosting del que salió (`luchovm_cloudpanel`). El
parentesco importa para leer el código: casi todo lo que hay acá ya estaba, y lo
que hubo que hacer fue **borrar**, no agregar. Se fueron los puertos publicados,
las IPs públicas dedicadas, la VPN, las redes privadas, los presupuestos, el
catálogo de planes y los créditos. Quedó el motor de VMs, la consola y el alta
con cloud-init.

**Las dos caras.** Son dos productos distintos sobre el mismo backend, y no se
mezclan:

- **`/ciber` — el cliente.** No sabe lo que es una VM ni tiene por qué saberlo.
  Ve un botón grande, un reloj y sus credenciales. Móvil y vertical primero.
- **`/` — la administración.** El panel heredado: máquinas, plantillas, usuarios,
  topes, paquetes de tiempo. Acá el usuario es el que administra.

**El saldo es TIEMPO, no plata.** Se vende en paquetes (30 min, 1 h, 3 h) y se
descuenta por segundo. Los minutos llevan origen: los **pagos** vuelven al banco
si terminás la sesión antes; los **gratis** no vuelven nunca, y esa asimetría es
lo que cierra el agujero de pedir una gratis, cortarla al minuto dos y acumular.

**Estado:** en producción sobre `/opt/cibercp`, servicio `cibercp-backend`.

---

## Estructura

```
/opt/cibercp
├── backend/
│   ├── src/
│   │   ├── config/        index.js (env) · rbac.js (roles y permisos)
│   │   │                  emailTemplates.js (los cuerpos de fábrica)
│   │   ├── db/            knex.js
│   │   ├── middleware/    auth · validate · audit · captcha · errorHandler
│   │   ├── routes/        auth · roles · users · templates · vms · host
│   │   │                  sesiones · tiempo · clases   ← el ciber
│   │   │                  payments · network · support · audit · settings
│   │   ├── services/      --- el ciber ---
│   │   │                  sesiones (el ciclo: pedir, entregar, terminar)
│   │   │                  presupuesto (cuánto hierro le toca a cada clase)
│   │   │                  cola (la estimación, con el arranque adentro)
│   │   │                  palabrasFaciles (la contraseña que se tipea con el pulgar)
│   │   │                  --- heredado del panel ---
│   │   │                  vmProvisioning (alta, edición, reinstalación, baja)
│   │   │                  cloudInit (seed NoCloud) · libvirtXml/Domain · diskImage
│   │   │                  networkEngine · nftGenerator/Apply · osDetect · guestAgent
│   │   │                  guestNetwork → linuxNetwork/windowsNetwork
│   │   │                  windowsFirstBoot  credencial escrita en el DISCO del clon
│   │   │                                    antes del primer arranque (libguestfs)
│   │   │                  windowsCredentials/linuxCredentials  la misma credencial
│   │   │                                    verificada por guest agent, y el reseteo
│   │   │                  provisioningStatus (la fase que ve la barra de progreso)
│   │   │                  templateKit (el CD que deja a una VM lista para ser plantilla)
│   │   │                  templatePublish (preflight + convertir/sellar/publicar)
│   │   │                  templateBuild · windowsUnattend (armado desatendido)
│   │   │                  vmTyping (teclea adentro de la VM por send-key)
│   │   │                  mailer · mailQueue · mailTemplates · secretBox
│   │   │                  mercadoPago (la pasarela) · supportTickets · avatars
│   │   │                  authTokens · privateIpAllocator · hostCapacity
│   │   │                  spiceProxy · serialConsole · consolePipe · consoleTickets
│   │   │                  hostInventory · vmState · vmUsage
│   │   ├── utils/         errors · http · schemas
│   │   ├── app.js
│   │   └── server.js
│   ├── migrations/        el historial completo, del panel y del ciber
│   ├── seeds/             roles+permisos · superadmin · plantillas · bridge · correos
│   ├── scripts/           create-admin.js (primer superadmin — la única puerta)
│   │                      importar-vms-del-host.js (las que ya estaban en el host)
│   ├── test/              node:test. `apiSinQuinientos` recorre TODOS los GET
│   ├── knexfile.js
│   └── .env               (no versionado — ver .env.example)
├── deploy/                Todo lo necesario para levantarlo en otra máquina
│   ├── install.sh · backup.sh · restore.sh
│   ├── nginx/             Vhost de ejemplo
│   └── network/           Plantilla del bridge ciberlan
├── templates/             Generación de plantillas (scripts + guía operativa)
│   ├── fetch-linux.sh · fetch-payload.sh
│   ├── make-unattend.sh · build-windows.sh · sin-recuperacion.sh · type-into-vm.sh
│   └── payload/           setup.ps1 · SetupComplete.cmd · configs de cloudbase-init
├── docs/
│   ├── instalacion.md     Instalar desde cero y reinstalar tras formatear
│   ├── api.md             Esquema REST, permisos por endpoint, modelo de datos
│   ├── plantillas.md      Cómo armar plantillas Linux y Windows
│   ├── runbook-network.md La única regla de red que sobrevive, y cómo se verifica
│   └── wiki/              El manual, en HTML
└── frontend/              Vite + React + TS + MUI v6 (en /var/www/cibercp-frontend)
    └── src/
        ├── theme/theme.ts  El lenguaje visual — tocar ACÁ, no en las páginas
        ├── layout/         AppShell (barra + cajón) — SOLO para administración
        ├── shared/         queryKeys · errorMessage · format · useToast · ErrorAlert
        │                   PageHeader · UserAvatar · Reloj (las cuatro ruedas)
        ├── auth/           store · AuthGuard · useAuthMe
        └── features/
            ├── ciber/      LA CARA DEL CLIENTE: CiberPage, BarraDelCiber,
            │               EnLaCola, Credenciales, ComprarTiempo
            ├── console/    La consola SPICE. En el ciber no es una herramienta:
            │               es EL producto (no hay SSH ni RDP a los que caer)
            ├── vms/        Administración de máquinas
            ├── admin/      users · templates · audit · settings
            └── support/    Tickets. Se monta en los DOS marcos
```

## Puesta en marcha

> **¿Instalación desde cero, o reinstalar después de formatear?** Está todo en
> **`docs/instalacion.md`**: `deploy/install.sh` hace el software en un paso, y el manual cubre lo
> que el script no puede adivinar —el túnel, los bridges, las rutas— que es lo que de verdad lleva
> tiempo. Respaldo y restauración: `deploy/backup.sh` y `deploy/restore.sh`.

Lo de abajo es el ciclo de trabajo sobre una instalación que ya existe.

```bash
cd /opt/cibercp/backend
npm install
npm run migrate
npm run seed                                     # roles, permisos, bridge, plantillas, correos
# ^ o solo los permisos, que es lo que hace falta cuando una versión agrega uno.
#   Sin esto, la pantalla que lo usa da 403:
#   npx knex seed:run --specific=01_roles_permissions.js
node scripts/create-admin.js --email vos@ejemplo.com   # primer superadmin
npm start                                        # http://192.168.15.2:8081
```

Si el host ya tenía VMs andando antes del panel, se importan con
`node scripts/importar-vms-del-host.js`. Entran **gestionadas pero con el XML
afuera**: el panel las lista, las prende y las apaga, pero no reconstruye su
XML. Ahí adentro vive su red —túneles, rutas, la IP de adentro del huésped— y
reescribirla las deja incomunicadas. Es idempotente y se reconoce por
`libvirt_uuid`, no por nombre.

En producción, `npm start` no se corre a mano: lo gestiona el servicio systemd
`cibercp-backend` (`systemctl status|restart cibercp-backend`, logs con
`journalctl -u cibercp-backend -f`), habilitado para arrancar solo en cada boot.

Antes de desplegar, los tres que tienen que estar en verde:

```bash
cd backend  && node --test "test/*.test.js"   # 330, incluido apiSinQuinientos
cd frontend && npx tsc --noEmit && npm run build   # el build corre el i18n-check
```

Comprobación rápida:

```bash
curl -s http://192.168.15.2:8081/api/health
```

### Frontend

`npm run build` deja el resultado en `frontend/dist`, pero **nginx no sirve desde ahí**: sirve desde
`/var/www/cibercp-frontend`. Compilar sin publicar deja el panel viejo en vivo sin ningún síntoma
visible, así que son un solo paso:

```bash
cd /opt/cibercp/frontend
npm run build
rsync -a --delete dist/ /var/www/cibercp-frontend/
grep -o 'assets/index-[A-Za-z0-9_-]*\.js' /var/www/cibercp-frontend/index.html   # debe coincidir con dist/index.html
```

**El `--delete` reemplazó a un `cp -a dist/.`, y es un cambio de criterio.** Antes los bundles de
builds anteriores quedaban a propósito: los nombres llevan hash, así que un navegador con el
`index.html` viejo cacheado seguía encontrando el JS que ese HTML referencia. La idea era limpiarlos
cada tanto y nunca pasó — este host llegó a **1534 archivos huérfanos y 26 MB** donde el build ocupa
2,4.

Lo que lo volcó no fue el espacio sino que **falseaba la verificación**. Hacer `grep` sobre el
directorio servido es la forma obvia de confirmar que un cambio llegó a producción, y con bundles
muertos de meses atrás da positivo sobre código que ya nadie carga: dice que el string viejo sigue
vivo cuando el `index.html` ni lo referencia. Pasó exactamente así al desplegar el cambio de la
unidad mínima.

A cambio se pierde el paracaídas de la pestaña con el HTML viejo. Es un mal acotado: quien tiene el
panel abierto durante un despliegue ya se come el reinicio del backend. No hace falta recargar
nginx: son archivos estáticos.

## Acceso al panel

Además del acceso directo por `http://192.168.15.2:8081` (backend), hay acceso público real:

> **Los nombres son todavía los del panel de hosting.** Se heredaron con el fork
> y siguen andando; cuando el ciber tenga nombre propio se cambian el
> `server_name` del vhost y los certificados, y nada más — el backend no los
> conoce salvo para armar los enlaces de los correos (`PANEL_PUBLIC_URL`).

| | |
|---|---|
| Frontend | `https://vms.luchoxyz97.com` — build de Vite servido por nginx desde `/var/www/cibercp-frontend` |
| API | `https://api-vms.luchoxyz97.com` — nginx hace reverse proxy a `http://192.168.15.2:8081` |
| IP dedicada | `38.180.185.97` — asignada al **host**, no a una VM. En el ciber ninguna VM recibe una dirección pública: es del host y punto |
| TLS | Let's Encrypt vía certbot, renovación automática (`certbot.timer`), aviso de vencimiento a `lucianoahelguero@gmail.com` |
| Firewall de esa IP | Restringida a `tcp/80,443` únicamente (`iptables INPUT`, ver `/etc/wireguard/wg0.conf`) — ningún otro puerto del host (SSH incluido) se expone por ahí |

Y esa IP es la **única** dirección pública del sistema. No hay pool, no hay
DNAT y no hay un solo puerto de VM publicado: una sesión del ciber sale a
internet por NAT y no recibe nada de afuera. Ver «La red del ciber».

Esta IP se gestiona igual que las otras del bloque (rutas `PostUp`/`PreDown` en `wg0.conf`), pero como
**dirección propia del host** (`ip addr add .../32 dev wanip`), más el
marcado `OUTPUT -s 38.180.185.97 -m addrtype ! --dst-type LOCAL` para que la respuesta salga por el
túnel (`fwmark 1` → tabla 100 → `wg0`) sin romper el tráfico local del propio host hacia sí mismo.

El `BIND_ADDR` del backend (`.env`) es `192.168.15.2` (LAN) — nginx le hace proxy a esa misma
IP:puerto, no a `127.0.0.1`, porque el backend **no escucha en loopback**. Es la razón por la que un
`curl http://127.0.0.1:8081` desde el host da «connection refused» y parece que el servicio está
caído cuando no lo está.

### Cloudflare

Los dos nombres van **proxeados** por Cloudflare (nube naranja). El origen sigue siendo alcanzable
por IP: el proxy es por el CDN y por no publicar el panel a un escaneo de puertos, **no** para
esconder `38.180.185.97`. Cloudflare solo cubre HTTP/HTTPS; TCP/UDP arbitrario es Spectrum, de pago.

Lo que hay que sostener del lado del panel:

- **SSL/TLS en Full (strict)**. En *Flexible*, Cloudflare habla al origen por el 80, nginx responde
  `301 → https` y se arma un bucle de redirección infinito.
- **Ninguna respuesta puede tardar más de 100 s**: Cloudflare la corta con un `524` y ese plazo no se
  configura en el plan gratuito. Por eso `ensureNetwork` (Windows y Linux) trata su `timeoutMs` como
  presupuesto **total**, y `waitUntilReady` no deja que un llamador se cuelgue del plazo, más largo,
  de una espera en vuelo.
- **Las consolas se sostienen con el ping de `server.js`** (`CONSOLE_SWEEP_MS`, 30 s): Cloudflare
  cierra los WebSocket inactivos al ~100 s y mirar una pantalla quieta no genera tráfico. Si
  alguna vez las consolas se cortan solas detrás del proxy, ese intervalo es la perilla.
- **Rocket Loader y la minificación de JS, apagados** (reescriben el bundle de la SPA), y una regla
  de *skip* de seguridad para `api-vms.luchoxyz97.com/*`, para que Bot Fight Mode no le conteste HTML
  de desafío a un `fetch` que espera JSON ni rechace el upgrade a WebSocket.

Al publicar frontend, comprobar el hash del bundle **desde afuera** y no solo contra `/var/www`
(ver `docs/instalacion.md`): hoy Cloudflare no cachea el `index.html` —`cf-cache-status: DYNAMIC`—
así que no hace falta purgar, pero eso depende de que el `no-cache` de nginx siga en su lugar.

### La IP real del cliente

`req.ip` es la IP pública real de quien hace la petición, y de eso depende que el **rate limit** de
login sea por cliente. Son **tres piezas y hacen falta las tres**; sacar cualquiera no rompe nada
visible, solo devuelve el agujero:

1. **`/etc/nginx/conf.d/cloudflare-realip.conf`** — `set_real_ip_from` con los rangos de Cloudflare
   más `real_ip_header CF-Connecting-IP`, así `$remote_addr` deja de ser el edge. Lo genera
   `deploy/nginx/cloudflare-realip.sh`; Cloudflare cambia esa lista cada tanto, y el síntoma de que
   quedó vieja es ver una IP de Cloudflare en `audit_log`.
2. **El vhost de la API pisa el `X-Forwarded-For`** con `$remote_addr` en vez de acumularlo con
   `$proxy_add_x_forwarded_for`. Es lo que impide que un cliente inyecte una IP inventada.
3. **`app.set('trust proxy', ['loopback', BIND_ADDR])`** en `app.js` — decía `'loopback'` a secas,
   que no matchea nunca porque nginx hace `proxy_pass` a `BIND_ADDR:8081`, no a loopback.

Antes de esto, **las 463 filas que tenía `audit_log` estaban todas con `192.168.15.2`** y los 20
logins por 15 minutos eran un cupo global: veinte intentos fallidos dejaban afuera a todos.

El orden importa: confiar el hop de nginx (3) sin las otras dos es **peor** que no arreglar nada,
porque cualquiera manda un `X-Forwarded-For` a gusto y se saltea el límite. Se comprueba mandando un
XFF falso y mirando qué quedó en `audit_log` — tiene que quedar la IP real, no la inventada.
Cloudflare, además, rechaza con 403 a quien intente fijar `CF-Connecting-IP` por su cuenta.

## Infraestructura de este host

| | |
|---|---|
| Hipervisor | KVM/QEMU vía libvirt (`qemu:///system`) |
| Bridge de las sesiones | `ciberlan` — sin puertos físicos, MTU 1400, `172.21.0.0/24` |
| Gateway de las sesiones | `172.21.0.1` (dirección del host en el bridge) |
| Salida a internet | WireGuard `wg0` → routing por `fwmark 1` / tabla 100 |
| Direcciones públicas | Una sola, la del host. Ninguna VM recibe una |
| Base de datos | MariaDB, base `cibercp` en `127.0.0.1:3306` |
| Discos | `/var/lib/cibercp/images` · seeds en `.../images/seeds` · plantillas en `/var/lib/cibercp/templates` |
| Tabla de nftables | `cibercp`, reglas en `/etc/cibercp/rules.nft` |

El MTU 1400 y el MSS clamp a 1360 vienen impuestos por el túnel WireGuard:
cualquier VM que use un MTU mayor va a tener conexiones que se cuelgan.

**El panel no lee ni modifica `wg0.conf`, ni toca las reglas de firewall del
host.** Genera **su propia tabla** de nftables (`cibercp`) y la reemplaza entera
en cada resync — `delete table` y redefinir, nunca `flush`. Es la razón por la
que el nombre de la tabla es lo primero que se cambia al forkear: dos paneles
apuntando al mismo nombre se borran las reglas mutuamente.

### Las máquinas que estaban antes

En este host viven dos VMs que **no son sesiones del ciber**: máquinas de
trabajo, anteriores al panel. Están importadas —se las ve, se prenden y se
apagan desde «Máquinas virtuales»— pero con `xml_gestionado_por_panel = 0`.

Esa marca es la línea que protege su red. Su conexión no la genera el panel:
viene del `PostUp` de `/etc/wireguard/wg0.conf` y de la configuración de adentro
del huésped, y vive en el `<interface>` del XML. Con la marca en cero, el panel
nunca reconstruye ese XML y nunca les reescribe la red por el guest agent —ni al
arrancarlas, ni con «reparar red», que el backend rechaza con un 409—. En la
ficha aparece dicho, no escondido.

El hierro que ocupan **sí se cuenta**: `hostCapacity.recursosDelHost()` mira
`virsh`, no la tabla, así que el presupuesto de las clases ya las descuenta.

## La red del ciber: una sola regla

Toda la red configurable del panel de hosting desapareció: puertos publicados,
IP pública dedicada, redes privadas, VPN. Una PC del ciber tiene exactamente dos
permisos: **salir a internet** y **hablar con nadie más**.

El aislamiento se sostiene en dos capas y hacen falta las dos:

1. **`<port isolated='yes'/>`** en el XML del dominio (`libvirtXml.js`). Es la
   real: el bridge no reenvía un solo cuadro entre puertos aislados, así que dos
   sesiones no se ven ni por ARP.
2. **Un `drop` en la cadena `forward`** de la tabla `cibercp`. Es el respaldo, y
   está para el día en que alguien defina un dominio a mano sin la primera.

`nftGenerator` quedó en 164 líneas y, lo que importa más, su ruleset es de
**tamaño constante**: toma el bridge y el perfil, no la lista de VMs. Antes
crecía con cada máquina y cada puerto publicado; ahora cien sesiones generan las
mismas reglas que una.

**Rotación de direcciones.** Las sesiones se reciclan cada pocos minutos, así que
una IP privada vuelve a entregarse enseguida y el inquilino nuevo heredaría los
flujos del anterior. Al liberarla se hace `conntrack -D` por origen y por destino
y la dirección entra en una **cola de enfriamiento** de 120 s
(`ENFRIAMIENTO_IP_SEGUNDOS`). Dos minutos y no dos horas: con un /24 y sesiones
cortas, un enfriamiento largo agota las direcciones antes que las sesiones, y
quedarse sin direcciones es peor que el riesgo que evita.

## El ciclo de una sesión

Una sesión es **una VM entregada más un reloj**. Se crea al vuelo con
`vmProvisioning.createVm` —la misma función que usa el panel— y se destruye
cuando el tiempo se acaba. No hay pileta de máquinas precalentadas, y conviene
decir por qué se descartó porque parecía buena idea: una VM tibia esperando
ocupa RAM **del mismo presupuesto que se está repartiendo**. Tres escritorios
Linux calientes son 6 GB que podrían ser tres sesiones más. Y como el sistema ya
tiene cola, el arranque de 30-40 s cae adentro de una espera que el usuario ya
está aceptando: no es tiempo nuevo, es tiempo que ya estaba.

### Hay dos formas de que termine, y son distintas a propósito

| | Qué pasa con la VM | Qué pasa con los minutos |
|---|---|---|
| **Terminar la sesión** (el botón) | Se destruye en el acto | Los **pagos** que sobran vuelven al banco |
| **Cerrar la pestaña** | Se guarda, con sus archivos y su contraseña | El reloj **sigue corriendo**: está ocupando hierro real |

La segunda es la única parte del modelo que puede sorprender a alguien, así que
**está dicha en la pantalla, antes y no después**. Y el incentivo está alineado
sin que haya que forzar nada: la salida que le conviene al usuario —terminar y
guardarse el sobrante— es justo la que nos conviene a nosotros, porque libera
hierro.

Una sesión **gratis** no tiene banco: al terminarla no se acredita nada. Y si se
queda sin latido, hay una gracia corta y se recoge, porque hay alguien en la cola
esperando ese lugar.

### El barrido

Corre **cada minuto**, no cada quince: el reloj de una sesión es lo que el
cliente está mirando, y una máquina viva cinco minutos después de la hora es
hierro que le estamos negando al que espera. Va encadenado con `setTimeout` y no
`setInterval`, porque destruir varias VMs tarda y `setInterval` largaría el
siguiente encima.

Del mismo ciclo cuelga el vencimiento de las máquinas del panel, que **apaga en
vez de destruir** —ver «El reloj de una máquina»— y la purga de la cola de
enfriamiento de direcciones.

## El presupuesto por clase

Es la pieza que ordena a todas las demás. El host tiene una cantidad fija de RAM
y de núcleos, y **se reparte explícitamente entre las clases**: gratis chico,
pago holgado, y un margen sin asignar para que el host respire.

Tres consecuencias que no son obvias:

- **La cola no se diseña, se deduce.** El largo de cada fila es el resultado del
  presupuesto y de la demanda. Si la cola paga se alarga, la respuesta no es
  cambiar la cola: es correr la línea, o comprar hierro.
- **Las clases no se prestan hierro.** Si sobra lugar en el presupuesto pago, la
  clase gratis **no** lo toma. Suena a desperdicio y es lo que hace que la
  promesa paga sea una promesa: el que paga no espera a que se desocupe alguien
  que no pagó.
- **El presupuesto no reserva máquinas: reserva lugar para ellas.** Cada VM se
  crea cuando le toca al usuario.

Se administra en **Capacidad → Reserva de recursos**, y como todo lo demás, desde el
teléfono. Se apoya en `hostCapacity`, que ya separaba «¿puedo seguir
prometiendo?» de «¿queda lugar de verdad?»; lo que se agregó es que la pregunta
se haga **por clase** y no sólo global.

### La estimación de la cola es real, no inventada

Cada sesión activa tiene un vencimiento duro conocido, así que el «faltan 9
minutos» se calcula. Un tiempo falso es la forma más rápida de perder la
confianza del que espera.

Y la cuenta **suma el arranque**: cuando se libera lugar, la VM siguiente todavía
tarda sus 30-40 s en estar lista (`SEGUNDOS_DE_ARRANQUE`). Sin eso el reloj
miente al final, que es justo cuando más se mira. Cuando no se puede saber,
`cola.estimar` devuelve `null` y la pantalla no dice nada — que es mejor que
decir un número inventado.

## El reloj de una máquina

Distinto del de las sesiones, y a propósito. Vive en dos columnas de `vms`:

| | |
|---|---|
| `expira_at` | Cuándo deja de andar. `NULL` = no vence, que es lo normal en una máquina de trabajo |
| `sin_cargo` | El vencimiento **no se aplica**. La fecha sigue guardada abajo |

**Al vencer se borra, con su disco.** La primera versión apagaba, con el
argumento de que una máquina tiene el trabajo de alguien adentro y borrar solo en
una fecha es irreversible. Es un buen argumento **para un cloud**, y esto no es
un cloud: es un ciber.

Una máquina apagada que nadie va a volver a prender es disco ocupado por algo que
ya no existe — y el disco es el recurso que se termina primero. Peor todavía, es
una promesa implícita de que los archivos siguen ahí: si mañana alguien la
prende y encuentra su trabajo, el modelo pasa a incluir un almacenamiento
persistente que nunca se vendió ni se dimensionó.

El resguardo **no** está en dudar al ejecutar, está en que poner la fecha sea una
decisión explícita: `expira_at` es `NULL` por defecto, no lo escribe nadie más
que un administrador, la pantalla dice que al llegar la fecha se borra con su
disco, y `sin_cargo` está ahí justamente para frenarlo sin perder el dato.

Y hay una máquina que **no puede tener fecha**: la importada del host. El panel
no sabe dónde está su disco —vive donde lo dejó quien la creó, no en la carpeta
del panel—, así que el borrado le destruiría el dominio y fallaría en silencio al
no encontrar el qcow2. Se rechaza al *poner* la fecha, no salteándola después: una
fecha que se guarda y no hace nada deja a quien la puso creyendo que la máquina
vence.

**Por qué son dos columnas y no una.** Poner `expira_at` en `NULL` para regalar
tiempo era una línea menos y hacía lo mismo… hasta que hubiera que sacar el
beneficio: la fecha original ya no existe y habría que inventar una. Con las dos,
quitar el regalo devuelve exactamente lo que había — incluido que la máquina se
apague en el acto si esa fecha ya pasó, cosa que la pantalla avisa **antes**.

Se edita en caliente desde «Editar». Es la única parte de ese diálogo que no
exige la VM apagada, y también es a propósito: son dos columnas —no tocan el
XML, ni el disco, ni la red— y el momento en que uno quiere regalar tiempo es
mientras la persona está usando la máquina.

## Los códigos de tiempo

Un texto que se canjea por minutos: `MESA47QP` y la persona tiene una hora. Se
administran en **Tiempo y precios → Paquetes de tiempo**, en la misma tarjeta que los
paquetes — son las dos formas en que entra tiempo a una cuenta, una se vende y la
otra se regala, y mirarlas juntas es lo que deja ver si la campaña tiene sentido
contra lo que cobrás.

**Son minutos canjeables, y eso es deliberado.** Entran a `users.minutos`, el
mismo lugar donde cae lo que alguien compra. O sea que se canjean en la próxima
máquina, la hacen **paga** —fila paga, presupuesto pago, con extensión— y vuelven
al banco si la sesión se termina antes.

Eso no rompe la regla del banco. Lo que nunca acredita es una **sesión gratis** al
terminarse, porque ahí el agujero sería pedir una, cortarla al minuto dos y
acumular. Un código lo emite un administrador, tiene tope de usos y vence: no hay
bucle que explotar.

### Tres decisiones que no son obvias

- **El alfabeto no tiene `0`, `O`, `1`, `I` ni `L`.** El código se dicta por
  teléfono y se copia de un papel, y confundir una O con un cero hace que el
  canje falle — pero el mensaje que llega es «el código no sirve». Se eligen con
  `crypto.randomInt`.
- **El texto no se puede editar.** Todo lo demás sí; el código no. Puede estar
  impreso en un volante: cambiarlo deja de funcionar sin que nadie se entere, y
  el síntoma le llega a quien lo canjea, no a quien lo cambió. Para cambiarlo se
  crea otro y se apaga este.
- **El tope por cuenta lo hace cumplir la base.** No hay `SELECT COUNT(*)`
  seguido de `INSERT`: entre los dos hay una ventana, y dos pedidos simultáneos
  con el mismo código la cruzan — que es exactamente lo que va a pasar cuando el
  código circule por WhatsApp. Se inserta con el `use_index` que corresponde y se
  deja que el UNIQUE rechace el duplicado. La carrera la pierde el segundo
  `INSERT`, no el negocio.

**Se canjea cuando se quiere, no sólo al registrarse.** En el panel de hosting el
código iba en el formulario de alta. Para un ciber eso es al revés de cómo se
usa: los códigos se reparten en papel, en el mostrador, y quien lo recibe ya
tiene cuenta. Así que el canje es una operación suelta, disponible siempre, y
plegada en la pantalla del cliente — un renglón chico que sólo ve quien lo está
buscando.

## La contraseña se tipea con el pulgar

`crypto.randomBytes(9).toString('base64url')` es impracticable en un teclado en
pantalla adentro de una VM. Las contraseñas del ciber son dos palabras españolas
y dos dígitos: `PerroMesa47`.

- **378 palabras sin tildes ni ñ.** Una `ñ` produce una contraseña que no se
  puede tipear desde un teclado que no la tiene, así que `palabrasFaciles.js`
  **valida la lista al cargar el módulo** y no en un test: un test se puede no
  correr, y el módulo se carga siempre.
- **23,8 bits**, que sería poco contra internet. Pero el ciber no publica ningún
  puerto: esta contraseña sólo se alcanza desde la consola, donde ya entró
  alguien autenticado, y lo único que cuida es el `sudo`, el UAC y la pantalla de
  bloqueo. Ahí sobran, y la facilidad de tipeo vale más.
- **La mayúscula inicial y los dos dígitos no son decorativos**: hacen que cumpla
  la política de Windows de 3 de 4 categorías sin tener que relajarla dentro de
  la imagen dorada.
- Se elige con `crypto.randomInt`, nunca con `Math.random`.

Además del botón de copiar, la consola tiene **«escribir la contraseña»**, que
usa `vmTyping` para tipearla adentro del huésped: en un teléfono, no tener que
copiarla a mano es la diferencia entre que la máquina se use y que no.

## Interfaz: el lenguaje visual de Google Cloud

La spec (`/root/cibercp.md`) pide "simular el estilo visual y experiencia de Google Cloud Platform".
Eso vive casi todo en **`frontend/src/theme/theme.ts`**, y ahí es donde hay que tocarlo: los
colores (`#1A73E8`, `#202124`, `#5F6368`, `#DADCE0`), la densidad y los defaults por componente
son del tema, no de las páginas. Un gris escrito a mano en una página es un lugar donde el
rediseño se despeina después.

Tres cosas que no son obvias:

- **Todos los botones van en MAYÚSCULAS** (`typography.button.textTransform: 'uppercase'`), como
  en la consola real. La excepción es el `Ctrl+Alt+Supr` del teclado en pantalla: es el nombre literal de
  una combinación de teclas, no un rótulo, y lleva su `textTransform: 'none'` explícito.
- **La barra ocupa el ancho completo y el cajón arranca debajo** (`AppShell.tsx`), que es la
  relación inversa a la del layout de MUI por defecto. La barra lleva `zIndex: drawer + 1` para
  eso; el cajón **temporal** de mobile necesita `drawer + 2` o la barra le tapa el primer ítem.
- **Las teclas del teclado en pantalla no son `Button` de MUI** sino `Box component="button"`, así que no
  heredan `typography.button`. Es lo que hace que un cambio de tema no las despeine.

**La marca —isotipo y nombre— se pinta con un solo componente**, `shared/PanelBrand.tsx`, y no
suelta en cada barra: estaba escrita en cuatro lugares (`AppShell`, `PublicLayout`, `SuspendedPage`
y la tarjeta del login) y cuatro copias de algo que crece es cómo se termina con isotipo en tres
pantallas y en la cuarta no. Los dos valores salen de `app_settings` —`panel_name` y `logo_url`— y
no del código, por lo mismo que el nombre: el frontend es un build estático, así que cambiarlos
compilados exigiría recompilar y volver a publicar.

`logo_url` vacío significa **sin ícono**, y es un estado válido: la barra queda mostrando solo el
nombre. Si apunta a una dirección muerta pasa lo mismo, y no aparece el glifo de imagen rota. Eso se
resuelve con `onError` y no mirando el código de respuesta, porque el `location /` de nginx termina
en `try_files ... /index.html`: una ruta que no existe devuelve **`index.html` con un 200**, que es
el mismo fallback de la SPA que ya había roto el favicon. La imagen falla al *decodificar*, no al
descargar.

El cajón se contrae a modo mini (solo iconos) y la elección se guarda en `localStorage`
(`cibercp_nav_collapsed`), igual que el teclado en pantalla guarda su altura.

### Buscador global

`features/search/` — busca VMs, usuarios, plantillas e IPs desde cualquier página, con `/` para
enfocarlo, flechas para recorrer y Enter para navegar.

Las colecciones son chicas, así que se traen enteras, react-query las cachea y **el filtrado es en
el cliente**: no hay endpoint de búsqueda en el backend. Cada consulta va condicionada por
`hasPermission`, el mismo criterio que filtra el menú lateral — sin eso, un usuario común
dispararía `GET /api/users` con cada tecla y se comería un 403 por pulsación.

Usa las claves **canónicas** de cada colección (`shared/queryKeys.ts`), no unas propias. Con
`['search','vms']` el índice quedaba desactualizado para siempre: react-query invalida por prefijo,
y ninguna invalidación del panel llegaba nunca a esa clave, así que crear o borrar una VM no se
reflejaba acá. Compartiendo la clave, además, abrir el buscador después de haber visitado una
página no vuelve a pedir nada. Y no consulta hasta que hay dos caracteres, que es cuando el panel de
resultados aparece: antes bastaba con enfocar el campo para disparar las cuatro consultas.

### Acceso rápido

Las últimas cuatro VMs que el usuario abrió, en el home. Viven en `localStorage`
(`features/dashboard/recentVms.ts`) y no en el servidor: es una comodidad de navegación de ese
navegador, no un dato del panel. Se guarda el **nombre** además del id para pintar la tarjeta sin
esperar a la API.

Ese nombre cacheado es justamente lo que hay que sostener a mano, porque la lista no se entera de
nada por su cuenta:

- **La clave es por usuario** (`cibercp_recent_vms:<id>`). `localStorage` es del navegador, no de la
  sesión: con una sola clave, quien iniciaba sesión después veía los nombres de las VMs del
  anterior y, al hacer clic, un 404.
- **Borrar una VM la borra de acá**, en los dos caminos (detalle y listado). Invalidar la caché de
  react-query no alcanza: no puede tocar `localStorage`, así que la tarjeta muerta se seguía
  pintando igual de bien que una viva.
- **Y el home la reconcilia igual**, cruzándola contra el listado de VMs, para lo que se borró en
  otra pestaña, en otro equipo, o para una VM que cambió de dueño. Se abstiene si el listado vino
  paginado (más de 100 VMs): ahí las que no entraron en la página parecerían borradas.

## Lo que el panel baja y lo que el panel pide

El frontend era **un solo archivo de 1,2 MB** (349 KB comprimidos) que se bajaba entero en cada
visita nueva: la grilla de datos completa aunque la primera pantalla no la use, la consola con
su teclado, las seis pantallas de administración que un usuario común no puede ni abrir. Con las
rutas en `React.lazy` (`App.tsx`), la carga inicial pasó a **522 KB / 175 KB comprimidos (−50%)** y
el resto llega cuando se abre.

Dos cosas que hay que saber para que siga funcionando:

- **Un helper exportado desde una página ata esa página al arranque.** `openConsoleWindow` vivía
  dentro del detalle de la VM y lo importaba el listado, así que la lista arrastraba las 870 líneas
  del detalle; `describeRunway` vivía dentro del panel de inicio y lo importaba el saldo de la barra
  superior, que está en **todas** las pantallas. Los dos se mudaron a módulos propios
  (`features/vms/consoleWindow.ts`, `features/billing/runway.ts`). Si alguien vuelve a exportar un
  helper desde una página, el corte deja de servir sin que nada avise.
- **`manualChunks` empeoró las cosas y por eso no está.** Agrupar a mano react / MUI / grilla parecía
  la jugada obvia para el caché del navegador; rolldown metió el MUI compartido dentro del trozo de
  la grilla y el arranque terminó importando de forma estática los 768 KB que se querían diferir. El
  corte automático por ruta lo hace bien solo.

### Consultas

`staleTime` global de 30 s (`app/queryClient.ts`). Con el default de react-query —cero— cada montaje
volvía a pedir: ir Panel → VMs → Panel → VMs en diez segundos eran ocho o diez consultas idénticas.
No retrasa nada de lo que cambia por acción del usuario, porque toda mutación invalida su clave y la
invalidación refetchea sin mirar el `staleTime`. Los catálogos (planes, plantillas, precios, bridges,
opciones de red) usan `CATALOGO_STALE_MS`, cinco minutos.

Los reintentos ya no cubren los 4xx: un 403 de permisos o un 404 de una VM borrada dan exactamente
lo mismo la segunda vez, y con una consulta que se repite cada cinco segundos eso era el doble de
ruido inútil.

### El consumo de una VM

Era lo más caro que hace el panel: `GET /vms/:id/usage` lanzaba **cuatro** procesos externos (un
`virsh domstate` para saber si estaba encendida, un `domstats` para la CPU, un `dommemstat` para la
RAM y una consulta al guest agent para el disco) y el detalle lo pide cada cinco segundos —2.880
procesos por hora por pestaña abierta—. Ahora es **uno**:

- Estado, CPU y RAM salen de un solo `virsh domstats --state --cpu-total --balloon`. Los tres le
  preguntaban lo mismo al mismo libvirt, y `balloon.unused`/`balloon.available` son exactamente los
  `unused`/`available` de `dommemstat`. Cada `virsh` es un fork+exec que abre su propia conexión al
  socket de libvirtd, así que fusionarlos no es cosmético.
- El disco se cachea 60 s: es la lectura más cara —viaja por virtio-serial con `--timeout 5`— y mide
  algo que no se mueve en cinco segundos.
- La respuesta entera se cachea 2 s, para que dos pestañas sobre la misma VM no dupliquen todo.
- Del lado del navegador, el sondeo se corta con la ventana sin foco y con la VM apagada. react-query
  ya pausaba con la **pestaña** oculta, pero eso mide `visibilityState`: con la ventana de consola
  abierta encima del detalle, las dos estaban «visibles» y las dos pedían (`useWindowFocused`).

Medido: tres lecturas espaciadas pasaron de 12 procesos externos a 4.

### Y lo que se decidió NO optimizar

Este host tiene 32 núcleos, 190 GB de RAM y la base entera pesa menos de 1 MB. Dos cosas quedaron
afuera a propósito:

- **Reescribir el ciclo de cobro como sentencias set-based.** Es el ahorro más grande sobre el papel
  (−200.000 consultas/día con 20 VMs) y con dos VMs no cambia nada. El motor tiene propiedades
  sutiles y documentadas —el `TIMESTAMPDIFF`, el `billed_until` que avanza por segundos cobrados, la
  idempotencia respecto del intervalo— que una reescritura pondría en juego sin ninguna red de
  contención. Es lo primero a atacar si la flota crece a decenas de VMs.
- **Saltear el `nft -f` cuando el ruleset no cambió.** Parece gratis y no lo es: el reconcile
  periódico existe justamente para deshacer un `nft flush` hecho a mano en una emergencia, y en ese
  caso el archivo en disco sigue siendo el correcto mientras el kernel no tiene ninguna regla.
  Comparar contra el archivo daría «no hay nada que hacer» con el firewall abierto.

Sí se hizo lo barato y seguro: **los permisos por rol se cachean cinco minutos** en memoria
(`services/userContext.js`), que corta a la mitad el SQL de cada request autenticado —eran dos
consultas por request, hasta 44 filas para un superadmin, y ninguna ruta escribe `role_permissions`;
los precios por unidad, lo mismo; y hay una **poda diaria de `refresh_tokens`**, que era la única
tabla que crecía sin techo (la rotación inserta una fila cada quince minutos por pestaña abierta y
revocar solo marcaba `revoked_at`, nunca borraba).

## La sesión se reconcilia contra la base, no contra el token

El JWT lleva **solo** `sub`, `email` y `role` — nada de nombre, saldo ni permisos — y el middleware
relee al usuario de la base en **cada** request (`backend/src/middleware/auth.js`). Es deliberado:
un cambio de rol o una suspensión rigen desde el request siguiente, sin esperar los 15 minutos del
token.

El panel, en cambio, guardaba el usuario al iniciar sesión (`sessionStorage`) y **no lo revisaba
nunca más**: el `AuthGuard` solo consultaba `/auth/me` si la copia guardada estaba rota. Un
administrador podía cambiar un nombre, ajustar el tiempo o suspender una cuenta, y el afectado seguía
viendo lo de antes aunque apretara F5.

Ahora la fuente de verdad es la consulta `['auth','me']` (`frontend/src/auth/useAuthMe.ts`) y el
store de zustand quedó como **espejo**: es lo que leen `hasPermission()`, la barra y el saludo del
panel, así que ninguna pantalla tuvo que cambiar. Tres detalles que sostienen el arreglo:

- **No hay spinner en cada recarga.** La copia guardada entra como `initialData` con
  `initialDataUpdatedAt: 0`: se entrega en el primer frame, pero vencida, así que se pinta al toque
  y la revalidación pasa por detrás. El spinner de pantalla completa quedó solo para el arranque
  sin copia utilizable.
- **`setUser` compara antes de escribir** (`sameUser()`). Sin eso, cada revalidación reescribiría el
  store para mostrar exactamente lo mismo — y, con el efecto observando el store, sería un bucle.
- **Se revalida al montar y al recuperar el foco de la pestaña**, sin polling. Una cuenta suspendida
  mientras el usuario mira una pantalla quieta se detecta en su próximo pedido de cualquier tipo,
  que es cuando importa: hasta entonces no puede hacer nada igual.

### Un 403 no es siempre el mismo 403

Que falte un permiso y que la cuenta esté suspendida son las dos cosas un 403, y el panel las tenía
que distinguir sin parsear mensajes. Por eso la cuenta suspendida devuelve `ACCOUNT_SUSPENDED`
(`ApiError.accountSuspended()`) y todo lo demás sigue devolviendo `FORBIDDEN`. El cliente HTTP
discrimina por el **código**, nunca por el status: mirar el 403 pelado haría que entrar a
`/admin/users` sin permiso — un no perfectamente normal, que el `PermissionGuard` ya resuelve
redirigiendo — cerrara la sesión.

Con `ACCOUNT_SUSPENDED`, la sesión se cierra y el motivo viaja por `sessionStorage` hasta
`/suspended` (ver abajo). El mismo camino, con otro cartel en el login, cubre al usuario borrado y
a la sesión vencida.

El motivo se lee de dos formas y la diferencia importa: `peekLogoutReason()` mira sin consumir —lo
usa el `AuthGuard` para elegir destino— y `takeLogoutReason()` lo gasta. Si el guard lo consumiera,
la pantalla de destino llegaría sin saber por qué está ahí; si nadie lo consumiera, «tu cuenta fue
suspendida» reaparecería en cada recarga aunque ya la hubieran reactivado.

### La pantalla de cuenta suspendida

`features/auth/SuspendedPage.tsx`, ruta `/suspended`. Solo la barra azul con el nombre del panel y
una card centrada: la cuenta está suspendida, las VMs siguen existiendo, y a quién escribirle. Se
llega por los dos caminos —intentar iniciar sesión con una cuenta suspendida, o que la suspendan
mientras se está adentro— porque son la misma situación y antes tenían dos respuestas distintas.

Vive **fuera** del `AuthGuard`: para cuando se llega, el cliente HTTP ya hizo `clear()`, así que un
guard la rebotaría al login, que es justo lo que se quiere evitar. Puede ser pública sin filtrar
nada porque no muestra ni un dato del usuario: es texto fijo. Si al montar sí hay sesión válida
—alguien escribió la URL a mano—, redirige al panel.

El correo de contacto sale de `app_settings.support_email`, que se edita junto al nombre del panel y
viaja por el mismo `GET /settings/public` sin autenticar. Sin dirección cargada, la card dice
«contactá a un administrador» en vez de mostrar un enlace a la nada.

Al cerrar sesión —y al ser expulsado— también se vacía la caché de react-query
(`app/queryClient.ts`). Los tokens salen de `sessionStorage`, pero las VMs, el saldo y los usuarios
seguían en memoria: quien ingresaba con otra cuenta en la misma pestaña los veía por un instante.
Se vacía en el próximo tick, no en el acto: primero tiene que desmontarse el `AppShell`, o sus
consultas refetchean sin token antes de desaparecer.

### Y la consola, que no pasa por ninguna de esas puertas

Suspender una cuenta le cortaba la API pero la dejaba **mirando y usando** la pantalla de su VM. El
upgrade de WebSocket no pasa por Express (`server.js`), así que nunca corre el middleware de
autenticación: no hay JWT, no se lee `users.status`, no se verifica de quién es la VM. Y una vez
abierta, la conexión no se volvía a revisar nunca. El ticket, además, guardaba `{vmId, kind}` y nada
más: sin dueño, no había forma ni de revocarlo ni de saber a quién pertenecía.

Tres piezas lo cierran:

- **El ticket lleva `userId`** (`consoleTickets.issue`), y al canjearlo se revalida contra la base
  que el usuario siga activo y siga teniendo acceso a esa VM. El ticket dura 30 segundos, y en esos
  30 segundos la cuenta puede quedar suspendida o la VM cambiar de dueño.
- **`consoleTickets.revokeForUser()`** se llama junto a `tokens.revokeAllForUser()`, en el mismo
  `if` de `PATCH /users/:id` —suspensión, cambio de rol, cambio de contraseña—. Sin eso quedaba una
  ventana de medio minuto para abrir una consola nueva con una cuenta ya suspendida.
- **Un barrido cada 30 s sobre las consolas abiertas** (`server.js`) que hace dos cosas: manda
  `ping` y cierra el socket que no contestó el `pong` anterior —antes no había latido, y un cliente
  que desaparecía sin cerrar dejaba el `virsh` y el pty colgados hasta el `proxy_read_timeout` de
  una hora de nginx, que mirando una pantalla quieta tampoco se dispara—; y con **una sola**
  consulta cierra con `1008` las consolas de los usuarios que dejaron de estar activos.

## Catálogo de plantillas

Cinco plantillas registradas en `/var/lib/libvirt/templates`. Armar nuevas **se hace desde el panel**
(ver más abajo); el porqué de cada decisión está en **`docs/plantillas.md`**.

| Plantilla | Familia | Rama | Provisionador | Mín. disco / RAM |
|---|---|---|---|---|
| Ubuntu 26.04 LTS | linux | — | `cloud-init` | 10 GB / 1 GB |
| Debian 13 | linux | — | `cloud-init` | 10 GB / 1 GB |
| AlmaLinux 10 | linux | — | `cloud-init` | 10 GB / 1 GB |
| Windows Server 2022 | windows | `server` | `cloudbase-init` | 40 GB / 2 GB |
| Windows 10 Enterprise LTSC 2021 | windows | **`client`** | `cloudbase-init` | 40 GB / 2 GB |

Las de Linux son imágenes cloud oficiales (se descargan, no se instalan). Las de Windows se
arman con instalación desatendida + `sysprep`.

### Dónde se ofrece cada imagen

Cada plantilla dice **en qué clase se ofrece**: `en_gratis` y `en_paga`. Es la
única compuerta —reemplazó a `clases_de_servicio.permite_windows`, a
`users.windows_habilitado` y a «que exista una plantilla de esa familia», tres
lugares para la misma pregunta— y se elige **al crear la imagen**: en el diálogo
de alta, en «Publicar como plantilla» y en «Armar Windows», además de los dos
interruptores de cada tarjeta del listado.

Se pregunta al crearla y no después porque publicar tarda minutos y armar un
Windows tarda cuarenta: quien lo lanzó ya cerró el diálogo. Las dos arrancan
apagadas a propósito —una imagen a medio armar no se pone en producción sola— y
por eso el listado marca con un cartel las que quedaron sin ninguna: es un estado
legítimo mientras se prueba, y también el que queda por olvido.

### Armar plantillas nuevas, desde el panel

Desde el **2026-08-20** no hace falta consola del host, y el catálogo dejó de estar limitado a lo que
tiene imagen cloud o desatendido: **Windows 7, 8.1, 10, 11, Server, Debian, Mint, lo que sea**.

| Lo que querés | Dónde |
|---|---|
| Cualquier sistema, instalado a mano | VM vacía + ISO por consola → ficha de la VM → **Preparar para plantilla** → **Publicar como plantilla** |
| Windows 10 / 11 / Server, desatendido | **Plantillas → Armar Windows** |
| Registrar un `.qcow2` que ya está en el disco | **Plantillas → Nueva** |

**Preparar** le monta a la VM un CD con lo que el panel necesita adentro —`cloud-init` o
`cloudbase-init`, el agente de invitado, y en Windows los drivers virtio— y muestra el comando a
correr. No se dispara solo a propósito: el canal que lo haría, el guest agent, es una de las cosas que
el kit instala. El botón «Tecleármelo adentro» lo manda por `virsh send-key`, que funciona **sin red,
sin puertos y sin agente**. Los dos kits terminan apagando la máquina, y **ese apagado es la señal**
de que se puede publicar.

**Publicar** verifica (dueño administrador, VM apagada, espacio), copia el disco **aplanando la cadena
de backing files**, sella con `virt-sysprep` y da de alta la fila en `os_templates`. Nunca pisa un
archivo publicado: el nombre lleva fecha y el viejo se conserva mientras tenga VMs colgadas.

**Armar Windows** lee las ediciones del ISO con `wimlib-imagex` y **deduce** el índice del WIM, la
carpeta de drivers virtio, la rama y la clave GVLK de la edición elegida — los cuatro parámetros que
`make-unattend.sh` recibe tecleados, y donde equivocarse no daba ningún síntoma hasta que la imagen
estaba construida cuarenta minutos después. Al terminar, la VM se apaga sola y la publicación se
encadena sola.

Todo el trabajo corre en segundo plano con su fila en `template_builds`, así que se puede cerrar el
diálogo, irse y volver a mirar desde el teléfono. El porqué de cada decisión está en
**`docs/plantillas.md` §0**; los endpoints, en `docs/api.md` §3.5 y §3.7. Los scripts de `templates/`
siguen andando y son el camino de rescate cuando el backend no está.

**Las dos familias comparten el mismo seed NoCloud**: un ISO `cidata` con `user-data`,
`meta-data` y `network-config` que genera el panel por VM. En Linux lo consume `cloud-init`;
en Windows, `cloudbase-init` configurado con el datasource `NoCloudConfigDriveService`. Por eso
hay una sola ruta de código en `src/services/cloudInit.js`.

La IP estática, la máscara, la puerta de enlace y el **MTU 1400** (tomado de
`network_bridges.mtu`, no de una constante) se inyectan en el primer arranque. La ruta por
defecto se instala **on-link**, porque con una IP `/32` el gateway queda fuera de la subred del
huésped — con `gateway4` la VM arranca sin salida a internet.

**La rama de Windows importa, y es un dato del catálogo.** `os_templates.windows_branch` distingue
`server` de `client` (Windows 10/11, LTSC). No es una etiqueta: en la rama cliente Windows
**deshabilita la cuenta `Administrator` integrada** en el pase `specialize` de *cada clon* —lo hace
`capisp.dll::DisableAdministratorIfApplicable`—, así que una VM puede quedar con la contraseña
correcta y el login fallando igual. Fue exactamente el bug de la plantilla LTSC. El panel lo
compensa (`services/windowsFirstBoot.js`) y `make-unattend.sh` toma la rama como parámetro y rechaza
una combinación incoherente con los drivers virtio.

## Reinstalar el sistema operativo

**`POST /vms/:id/reinstall`** vuelve a instalar la **misma plantilla** sobre una VM existente. Ya no
hace falta borrar la máquina para tener un sistema limpio, que es lo que decía este README hasta el
2026-08-09.

Lo que **se conserva**: el nombre, el UUID, la MAC y la IP privada. Lo que **se pierde**:
todo el contenido del disco. Por eso pide la misma confirmación que el borrado —tipear el nombre— y
el **servidor la exige**, no solo el diálogo.

### Por qué antes no existía, y qué cambió

El motivo era bueno: el estado más peligroso del panel es *una VM a medio reclonar, con la IP
todavía asignada*. No se ignoró, se resolvió. El disco y el seed nuevos se construyen **completos, al
lado** de los viejos (`<vm>.qcow2.new`, `<vm>-seed.iso.new`) y recién entonces se intercambian con
`rename(2)`, que es atómico dentro del mismo filesystem: **nunca existe el instante «sin disco»**.
Todo lo que puede fallar —imagen ausente, disco lleno, `cloud-localds` que no está— falla **antes**
de tocar nada, y la VM queda intacta y corriendo con su sistema anterior. Verificado forzando el
fallo: la VM sigue encendida, con su IP, su UUID y su disco original.

Dos detalles que no son adorno:

- **El seed se pone en su lugar ANTES que el disco.** Si el proceso muere entre los dos `rename`,
  *seed nuevo + disco viejo* no hace daño: el disco viejo ya consumió su `instance-id` y cloud-init
  no reejecuta nada. Al revés —*disco nuevo + seed viejo*— la VM se autoconfiguraría con la
  contraseña de la instalación anterior, que ya nadie tiene, y quedaría inaccesible salvo por la consola.
- **No se llama `billing.settleVm`.** La VM no cambia de precio ni de dueño, así que el ciclo de
  cobro sigue corriendo solo; llamarlo dejaría un cargo agregado en el libro mayor que después nadie
  sabe de dónde salió. Y `billed_until` no se toca: ponerlo en `NOW()` regalaría hasta un minuto de
  consumo por reinstalación.

Medido de punta a punta sobre una Ubuntu: **0,8 s**.

## VM vacía: instalar un sistema a mano desde un ISO

El catálogo de plantillas cubre lo que el panel sabe aprovisionar solo. Para todo lo demás —una
distribución que no está, una versión vieja de Windows, un sistema que hay que particionar de una
forma particular— hay **VM vacía**: disco en blanco, sin sistema operativo, y un ISO para instalarlo
a mano.

Es una atribución de **administrador** (`plans.manage`, el mismo permiso que salirse del catálogo).
El criterio es el mismo: no es un producto que un usuario pueda usar solo. Se entrega **apagada**,
sin usuario, sin contraseña y sin puerto de acceso publicado, y hasta que alguien instale algo la
única vía de entrada es la consola local.

### La biblioteca de ISOs

Los ISOs viven en `ISOS_PATH` (por defecto `/var/lib/libvirt/isos`) y el panel **solo lee** de ahí.
Se dejan por `scp` y aparecen en el selector; se borran y desaparecen. No hay alta por HTTP —son
varios GB por request— ni catálogo en base, que sería una segunda fuente de verdad que miente el día
que alguien borra un archivo a mano.

Los archivos tienen que ser legibles por el usuario de QEMU (`libvirt-qemu`).

### El ISO de virtio-win no es opcional si vas a instalar Windows

El disco de las VMs es **virtio**, que es el rápido. Un instalador de Windows **no ve un disco
virtio**: llega a la pantalla de particionado y dice *«no se encontraron unidades»*, sin más
explicación. Los drivers vienen en un ISO aparte que publica Red Hat, `virtio-win-<version>.iso`.

Por eso, a una VM vacía el panel le monta **dos** unidades ópticas:

| target | contenido |
|---|---|
| `sdc` | el ISO de instalación, el que se monta y se expulsa desde el panel |
| `sdd` | los drivers virtio, fijos |

Durante la instalación de Windows, en esa pantalla sin unidades, se elige **«Cargar controlador»** y
se apunta a la segunda unidad. Con las dos montadas a la vez no hay que expulsar el instalador para
cargar los drivers, que es exactamente el problema que tendría una sola bandeja.

Cuál archivo se usa lo resuelve el servidor: **el `virtio-win*` de nombre más alto** que haya en el
directorio. El nombre lleva la versión adentro, así que clavarla en la configuración obligaría a
editarla cada vez que se baja una nueva, y el síntoma de olvidarse sería una VM de Windows que no ve
su disco. `GET /host/isos` devuelve cuál quedó elegido y su ruta, y la pantalla lo muestra —o avisa
en amarillo si **no hay ninguno**, antes de que alguien arranque el instalador y se plante.

A las VMs con plantilla no se les monta: no hay nadie instalando Windows a mano ahí.

### El arranque es por dispositivo, no global

El generador de XML emitía `<os><boot dev='hd'/></os>`: un solo orden para todo el dominio, que hay
que reescribir entero para cambiarlo. Ahora el orden vive **en cada disco**:

```xml
<disk device='disk'>  <target dev='vda' bus='virtio'/>  <boot order='1'/>  <!-- 2 con ISO montado -->
<disk device='cdrom'> <target dev='sdc' bus='sata'/>   <boot order='1'/>  <!-- solo si hay medio -->
<disk device='cdrom'> <target dev='sdd' bus='sata'/>                      <!-- drivers, nunca arranca -->
```

Montar un ISO pasa a ser mover un número. Es además el modelo que ya usaban las VMs adoptadas del
host, así que dejó de haber dos formas de decir lo mismo.

**La bandeja `sdc` se agrega siempre, aunque esté vacía.** Es lo que permite cambiar el medio en
caliente después: `virsh change-media` reemplaza el contenido de una bandeja que ya existe, y eso sí
funciona con la VM encendida. Sin la bandeja habría que agregarle un dispositivo a un dominio vivo.

> **`virsh reboot` NO aplica el cambio.** Es un reset ACPI dentro del **mismo proceso QEMU**, y ese
> proceso ya tiene su configuración en memoria: no relee el XML redefinido. Sólo un proceso nuevo
> —`destroy`/`shutdown` y después `start`— arranca con la configuración nueva. Es la trampa de todo
> esto: con `reboot` la operación *parece* funcionar y no cambia nada. Por eso el panel hace un ciclo
> de apagado real y el diálogo lo dice con todas las letras.

### Formatear no es reinstalar

En una VM con plantilla, «Reinstalar» vuelve a la imagen de origen. En una vacía no hay origen al
cual volver, así que la operación equivalente es **formatear**: el disco se borra y se vuelve a crear
vacío, del mismo tamaño. Se borra y recrea el qcow2 en vez de escribirle ceros —es instantáneo y le
devuelve el espacio al host— y **el ISO montado se conserva**, porque quien formatea casi siempre lo
hace para volver a instalar.

El botón cambia de nombre solo: dice «Formatear» si la VM no tiene plantilla, y «Reinstalar» si la
tiene.

## Reconocer qué sistema quedó instalado

Una VM instalada a mano no trae `qemu-guest-agent`. Las imágenes cloud sí —por eso alcanzaba antes—,
pero un ISO de instalación no instala nada que el panel pueda usar para preguntar. El resultado era
que la máquina se quedaba en `os_family = 'unknown'` para siempre, y con eso a mitad de camino: sin
puerto de acceso publicado, con el reseteo de contraseña asumiendo Linux y sin forma de
reconfigurarle la red.

**`POST /vms/:id/detect-os`** ahora tiene **tres canales**, de más a menos confiable:

1. **`qemu-guest-agent`** — lo dice el sistema que está *corriendo*. Es la verdad, y además no toca el
   disco, así que sirve con la VM encendida.
2. **El disco, con `virt-inspector`** — lo que está *instalado*. No es lo mismo (un disco puede tener
   dos sistemas y arrancar uno) pero es una respuesta real y **no necesita que el huésped colabore**.
3. **La plantilla de origen** — el fallback de siempre. Una VM vacía no tiene.

El canal del disco no agrega una dependencia: **libguestfs ya era dependencia de producción** de este
panel. `windowsFirstBoot.js` y `linuxCredentials.js` usan `guestfish -i`, y ese `-i` corre
exactamente esta misma inspección — sólo que para saber dónde montar, y el resultado se tiraba.
Medido sobre una VM real: **3 segundos**.

Se guarda en la VM lo detectado (`os_variant`, `windows_branch`) y **de qué canal salió**
(`os_detected_source`). Eso último no es adorno: permite que la pantalla diga «esto lo leí del disco»
en vez de afirmar de más, porque leer el disco de una VM encendida puede dar una foto a medio
escribir.

De regalo, la rama de Windows —cliente o servidor— la reporta `virt-inspector` sola
(`<product_variant>`), así que no hay que mantenerla a mano en ningún catálogo.

### Lo que se destraba al detectar

Detectar no es cosmético: es lo que habilita el resto.

- **Se publica el puerto de acceso.** El alta saltea `provisionDefaultPorts` en las VMs vacías con el
  comentario de que «se abre después, cuando `detect-os` confirme que hay algo instalado». Ese
  *después* no existía: se instalaba Windows, se detectaba, y el 3389 no se publicaba nunca. Ahora se
  llama, y **sólo en la transición** de `unknown` a un sistema real (llamarlo en cada clic dispararía
  un `syncAllRules` por gusto). Devuelve `null` solo si la VM no tiene IP pública.
- **La consola deja de ofrecer sólo la local** y pasa a ofrecer SSH o RDP, el que corresponda.
- **El reseteo de contraseña** toma el camino correcto en vez de asumir Linux.

### Sin guest agent no hay red automática

Conviene decirlo claro: **la red del huésped se configura por el `qemu-guest-agent` y por ningún otro
lado**, ni en Linux ni en Windows. Es el único canal que entra sin depender de la red de la VM —que
es justamente lo que hay que reparar—, y por eso `linuxNetwork` y `windowsNetwork` lo usan los dos.

En una VM instalada a mano eso significa un problema de huevo y gallina: sin red no se puede
`apt install qemu-guest-agent`, y sin el agente el panel no puede darle red. **Se rompe a mano, una
vez**, entrando por la consola local y configurando la red con el esquema del panel (`/32` + gateway
`on-link` + MTU 1400; ver *Modelo de red vigente*). Con eso se instala el agente, y a partir de ahí
todo lo demás funciona solo, incluido «Reparar red» en cada arranque.

La ficha avisa cuando el agente falta y muestra **el comando exacto para el sistema detectado**:
`apt` en Debian/Ubuntu, `dnf` en la familia Red Hat, y en Windows el `.msi` que viene en el ISO de
virtio-win —que en una VM vacía ya está montado en la segunda unidad.

## Restablecer la contraseña de una VM

**`POST /vms/:id/password/reset`** genera una contraseña nueva y la aplica adentro. Cuál de los dos
caminos se usa lo decide el estado de la VM:

| | VM encendida | VM apagada |
|---|---|---|
| **Linux** | por el guest agent, sin reiniciar | el host reescribe `/etc/shadow` en el disco con libguestfs (~6 s) |
| **Windows** | por el guest agent, sin reiniciar | **no se puede**: hay que encenderla |

**Por qué en Windows no hay camino offline.** El único hook que corre como SYSTEM sin iniciar sesión
es `SetupComplete.cmd`, y lo dispara el motor de *Setup*: en una VM ya instalada no se ejecuta nunca
más. Las alternativas —un servicio one-shot inyectado, el truco de reemplazar `utilman.exe`— dejarían
una **puerta trasera permanente** en la imagen del cliente, y escribir el hash NT en el SAM no es
viable desde Windows 10 1607 (va cifrado con AES derivado del bootkey; `chntpw` solo sabe borrar).
Encender la VM y usar el agente es más honesto y no deja nada instalado.

En Linux el reseteo además **habilita `PasswordAuthentication` en sshd**, y lo informa. Sin eso, en
una VM creada con clave SSH la contraseña queda perfecta y el login la rechaza igual: las imágenes
cloud traen `PasswordAuthentication no`. Entregar una contraseña que no sirve para entrar es peor
que no entregar nada, pero es un cambio en la postura de seguridad de una máquina ajena y por eso se
dice.

La contraseña **nunca viaja en el `argv` de un proceso del huésped** —ahí la leería cualquier usuario
sin privilegios de esa VM en `/proc/*/cmdline`—: se manda el hash, y por stdin (`input-data` de
qemu-ga).

**Re-autenticación, matizada.** Al dueño sobre su propia VM no se le pide la contraseña del panel:
con ese mismo token puede *borrar* la máquina entera, así que exigírsela para lo estrictamente menos
grave es fricción sin beneficio. A un administrador sobre una VM ajena **sí**. Y el aviso por correo
va siempre **al dueño**, no a quien ejecutó la acción: un cambio de credencial que el titular no
puede ver es indistinguible de un compromiso.

## Editar una VM

El botón **«Editar»** (antes «Recursos», que solo movía vCPU/RAM/disco) cambia el plan, la red, los
recursos y el nombre. Siempre con la VM **apagada**: el disco, el bridge de la interfaz y el nombre
del dominio no se pueden mover en caliente sin dejarla incoherente.

Todo se **previsualiza en el servidor** antes de aplicar (`POST /vms/:id/edit-preview`). No es un
lujo: las consecuencias no se leen del formulario —la tarifa cambia, los puertos publicados pasan a
ser internos o al revés, la VM puede salirse del catálogo— y calcularlas en el frontend obligaría a
duplicar ahí las reglas de facturación y de red.

Tres cosas que no son obvias:

**La red de adentro del huésped se aplica al ENCENDER.** Con la VM apagada no hay a quién
escribirle, y regenerar el seed con un `instance-id` nuevo le haría reejecutar a cloud-init todos
sus módulos por-instancia, contraseña incluida. Así que el arranque reconcilia la red por guest
agent (`services/guestNetwork.js` → `linuxNetwork`/`windowsNetwork`), que va por virtio-serial y no
necesita red — justo lo que hace falta para arreglar una VM que se quedó sin ella. Es idempotente y
corre en **cada** arranque, no solo tras un cambio: eso además tapa el hueco de `reassignIp`, que
cambiaba la IP en la base y en el firewall y dejaba la VM sin red sin avisar.

**En Linux hay que sacarle la red a cloud-init, no taparla.** Netplan no pisa archivos, los
*fusiona*: dejar el `50-cloud-init.yaml` y agregar un `99-cibercp.yaml` con otra IP deja la interfaz
con **las dos** direcciones y **dos rutas por defecto** — comprobado. El script desactiva la
configuración de red de cloud-init (su forma soportada de ceder el control), borra su archivo y
escribe el propio **matcheando por MAC**: el nombre de la interfaz no es estable, porque era ese
mismo archivo el que la renombraba a `eth0`, y una config escrita para `eth0` deja de aplicar y la
VM arranca sin IPv4.

**El disco nunca se achica** y un plan más chico se rechaza nombrando los dos tamaños. Reducirlo
exigiría haber reducido antes el sistema de archivos desde adentro, y el panel no puede saber si se
hizo.

## VMs del panel

Las VMs que ya existían en el host (`luchoxyz97` y `pterodactyl`) están **migradas a
gestionadas** (`managed = 1`): encendido, apagado, suspensión administrativa, consola, red y
puertos operan igual que sobre cualquier VM creada por el panel. La migración **no** reescribió su
XML, ni su disco, ni su red — sigue corriendo la configuración que ya tenían.

El sistema operativo de cada VM se detecta en vivo (`vms.os_family`), con esta prioridad:

1. `qemu-guest-agent` (lo dice el propio huésped);
2. la familia de la plantilla de origen.

Hubo un nivel intermedio que sondeaba TCP 3389/22 desde el host. Se quitó porque no podía
funcionar: la regla `INPUT -i wanip -j DROP` descarta el SYN-ACK de vuelta, así que el sondeo
siempre daba negativo y encima agotaba su timeout antes de rendirse.

Eso es lo que hace que el panel ofrezca **SSH en Linux y RDP en Windows** en vez de las dos.
Ofrecer un `.rdp` contra un huésped Linux era lo que producía el "error de autenticación"
reportado: `luchoxyz97` y `pterodactyl` corren AlmaLinux 10.

### Si se reinicia el host, la VM vuelve al estado en que la dejaste

Una VM que el panel encendió **vuelve sola** cuando arranca el host —un corte de luz, un kernel
nuevo, un `reboot`—; una que el panel apagó, no. Lo aplica libvirt con su bandera `autostart`, y esa
bandera es a propósito el único lugar donde vive ese «estado deseado»: la pone `virsh` al arrancar
libvirtd, sin depender de que el backend esté vivo ni de que llegue a tiempo. Una columna nuestra
solo serviría si algo la leyera después del corte, y justo después de un corte no hay nada nuestro
corriendo.

La bandera sigue a la **intención**, no al estado observado, y por eso se pone y se saca en
`libvirtDomain` —donde pasan todos los caminos— y no en cada ruta: encender es pedir que la VM esté
encendida; apagar, suspender por mora o suspender administrativamente es pedir que se quede apagada.
Un `reboot` o un ciclo para tomar un ISO no cambian nada, porque no son un cambio de intención.

> Esto **no** lo cubría `<on_reboot>restart</on_reboot>` del XML: eso es el reinicio pedido desde
> *adentro* del huésped. Hasta el 2026-08-19 el panel no tocaba `autostart` en ningún lado, así que
> un corte de luz apagaba a todos los clientes y nadie los volvía a encender: el panel solo anotaba
> «shut off» la próxima vez que alguien abría el listado.

Al arrancar, el backend hace una pasada que **solo agrega** la bandera —las VMs encendidas que no la
tengan, salvo las suspendidas—. Que sea asimétrica es deliberado: el momento en que más VMs se ven
apagadas es justo después de un corte, y una pasada simétrica ahí les borraría la intención a todas,
dejando el próximo corte peor que este. Sacar la bandera queda reservado a un apagado **pedido** por
el panel.

Consecuencia práctica: una VM redefinida a mano (`virsh define`, restauración de un respaldo) queda
sin bandera. Se repone encendiéndola una vez desde el panel.

## Red de las VMs Windows: por qué el panel la reconcilia

cloudbase-init resultó **no ser confiable** para configurar la red. Se observaron dos fallas
distintas, ambas silenciosas y ambas dejando la VM con una APIPA `169.254.x.x` (o sea, sin red):

1. Su `NetworkConfigPlugin` no soporta IP `/32` con gateway fuera de subred — Windows lo rechaza
   con el error 87. Resuelto dejando de mandarle `network-config` (ver `docs/plantillas.md`).
2. Su `UserDataPlugin` ejecutó el script del panel en el primer arranque y **terminó en 1 segundo,
   con código 0 y sin ninguna salida** — ni siquiera llegó a abrir su transcript. El mismo script,
   corrido después a mano, funciona perfecto. Es intermitente: en arranques posteriores sí corre.
   Y cloudbase-init marca el plugin como "ya ejecutado", así que **nunca reintenta**.

En vez de seguir dependiendo de cuándo cloudbase-init decida correr, el panel **verifica el
resultado y lo corrige por su cuenta** (`src/services/windowsNetwork.js`). El canal es el
qemu-guest-agent sobre virtio-serial, que funciona aunque la VM no tenga red — que es exactamente
el caso a reparar. Es idempotente: si la IP ya está puesta, no toca nada.

- **Automático:** al crear una VM Windows, en segundo plano (el alta no espera a que Windows arranque).
- **Manual:** botón *Reparar red* en la pestaña Red, o `POST /api/vms/:id/network/reapply`.

## La consola

**En el ciber la consola no es una herramienta: es el producto.** En el panel de
hosting era el camino de rescate cuando el SSH o el RDP no respondían. Acá no hay
SSH ni RDP —no se publica un solo puerto—, así que un bug en la consola es el
producto que no funciona, y la portabilidad al teléfono no es comodidad sino el
mercado entero. Cualquier regresión acá es prioridad máxima.

**Hay una sola.** Había dos —la gráfica y una terminal serie sobre el pty del
dominio— y la segunda se fue: para alguien que viene a usar un escritorio, una
terminal en negro no es un rescate, es una pantalla que no entiende. Para
administrar están `virsh console` y virt-manager, que además no dependen de que
el panel esté vivo. Con ella se fueron xterm y sus 331 kB de bundle.

Es **out-of-band**: funciona aunque la red del huésped esté rota, porque no pasa
por ella. Va sobre **SPICE**. El navegador no habla SPICE ni TCP, así que
`services/spiceProxy.js` empalma cada WebSocket con el puerto que libvirt deja en `127.0.0.1` —el
puerto nunca sale del host y se averigua en vivo, porque `autoport` lo reasigna en cada arranque—.

Tres cosas que RFB no daba y por las que se cambió:

| | Cómo |
|---|---|
| **Sonido** | Canal `playback` en **Opus**, decodificado con MediaSource. Son ~64 kbit/s; en crudo serían ~1,4 Mbit/s. Arranca **silenciado**: ningún navegador deja que un `<audio>` suene sin un gesto, así que el botón de sonido **es** ese gesto. |
| **Resolución** | El cliente le pide el tamaño al `spice-vdagent` del huésped por el canal `com.redhat.spice.0`. En pantallas anchas sigue a la ventana; en un teléfono se fija en 1280×720 y se navega con los dedos, porque un escritorio a 390 px no se adapta, se vuelve ilegible. |
| **Ancho de banda** | `image auto_glz`, `jpeg` y `zlib` automáticos y `streaming filter`, declarados en el XML del dominio: se ven en el `-spice …` del proceso de QEMU. |

**Sin el agente adentro de la VM no hay cambio de resolución** —la consola anda y suena igual, pero
el escritorio se queda con la resolución de arranque— y la pantalla lo avisa. Lo instala el kit de
plantillas (`services/templateKit.js`): `spice-vdagent` en Linux, `spice-guest-tools` en Windows.

### Dos cosas que hay que saber si se toca esto

**El ticket ya no es de un solo uso.** SPICE abre **una conexión por canal** (main, display, inputs,
cursor, playback), así que el navegador levanta varios WebSockets y el ticket se canjea varias veces.
Lo que sostiene la seguridad no es el contador sino que `server.js` revalida **en cada canje**, contra
la base, que el usuario exista, siga activo y siga teniendo acceso a esa VM.

**Lo que el cliente manda antes de que haya a dónde escribirlo se guarda** (`services/consolePipe.js`).
`ws` emite los mensajes a medida que llegan y los que no tienen oyente se pierden. Atender una consola
arranca con un `virsh dumpxml` —cientos de milisegundos— y en SPICE **habla primero el cliente**: sin
ese buffer, la cabecera de enlace se perdía y el servidor la esperaba para siempre. El síntoma es de
los peores: el WebSocket abre bien, no da ningún error, y no vuelve jamás un solo byte. Con el
protocolo anterior no pasaba porque ahí hablaba primero el servidor. La consola de texto tenía el
mismo problema con su Enter inicial, y se arregló igual.

### En el teléfono

| Gesto | Qué hace |
|---|---|
| Toque | Clic izquierdo ahí |
| Toque sostenido | Clic derecho (con una vibración corta, porque no hay cursor que avise) |
| Arrastre con un dedo | Mueve el puntero |
| Arrastre con dos dedos | Desplaza la vista |
| Pellizco | Acerca y aleja |
| Doble toque | Ajusta a la pantalla |

Un dedo mueve el **puntero** y no la vista, al revés de lo que hace una página web: adentro hay un
escritorio y lo que uno quiere con el dedo es apuntar.

### El cliente es de terceros y está vendorizado

`frontend/src/vendor/spice-html5` (LGPL-3.0). **No se modifica**: lo que el panel agrega encima vive
en `spiceClient.ts`, `spiceTarget.ts` y `spiceTouch.ts`, que lo envuelven. Sale en su propio trozo de
Vite y con mapa de fuente, que es lo que la licencia pide —que se pueda reemplazar por otra versión—.
El detalle, en el README de esa carpeta.

## Teclado de la consola

Es un **ANSI de 104 teclas** con la distribución física real: fila de función, bloque QWERTY, clúster
de edición, flechas en T invertida y pad numérico. El layout vive como datos en `keyboardLayout.ts`,
separado del render, porque lo que hace que un teclado en pantalla se sienta real no son los rótulos
sino los **anchos**: Tab 1.5u, Bloq Mayús 1.75u, Shift izquierdo 2.25u, barra 6.25u. Con esos números
cada fila suma exactamente 15u y las filas quedan alineadas solas, sin calcular una sola posición.

Esos anchos se aplican como `flex-grow`, así que el teclado escala con el ancho de la ventana sin
recalcular nada. Todo sale de una sola variable CSS, `--kh` (la altura de una tecla): el ancho de cada
tecla, el ancho total del teclado y las tipografías.

```css
--kh: clamp(26px, 4vw, 38px);
width: calc(var(--kh) * 19);     /* sin pad numérico  */
width: calc(var(--kh) * 23.5);   /* con pad, ≥900px   */
```

El **piso de 26 px** no es decorativo. Con la regla anterior (solo `4vw`) el teclado escalaba, sí, pero
en un teléfono de 360 px las teclas quedaban en 17 px con leyendas de 7 px: ilegible e imposible de
tocar. Por debajo del piso el teclado deja de encoger y el contenedor scrollea en horizontal. El techo
de 38 px evita el problema opuesto: que en un monitor ancho las teclas se estiren en vez de quedarse en
su tamaño natural y centrarse.

El pad numérico aparece recién a partir de 900 px, donde ya entra sin robarle ancho a las teclas que de
verdad se usan en una consola.

| Ventana | Tecla | Fuente | Scroll H |
|---|---|---|---|
| 360 px | 26 px | 10 px | 150 px |
| 520 px | 26 px | 10 px | no |
| 768 px | 30 px | 12 px | no |
| 900 px | 36 px | 14 px | no (aparece el pad) |
| ≥1024 px | 39 px | 14 px | no |

El centrado usa `margin-inline: auto` sobre un bloque de ancho fijo: cuando sobra lugar centra, y
cuando falta la especificación resuelve los márgenes a 0, así que el teclado se pega al borde izquierdo
y se scrollea **sin recortarse**. Centrar con flex/grid sí recorta el arranque cuando el hijo desborda.

### Redimensionado con el dedo

La barra de arrastre del borde superior cambia el tamaño del teclado. Como **todo** deriva de `--kh`,
alcanza con hacer arrastrable esa única variable: al mover el dedo se reescala el teclado entero,
tipografías incluidas.

- **Pointer Events**, no `touch*` + `mouse*` por separado: unifica dedo, mouse y lápiz en un camino.
- **`setPointerCapture`** es lo que hace que el gesto siga vivo cuando el dedo se sale de la barra. Sin
  eso el arrastre se corta apenas te desviás unos píxeles y se siente roto.
- **`touch-action: none`** en la barra, o el navegador se queda con el gesto para hacer scroll y el
  arrastre con el dedo directamente no funciona.
- El delta se divide por las 6 filas, así que el gesto es **1:1**: mover el dedo 60 px hacia arriba
  agranda el teclado exactamente 60 px de alto.

Doble toque en la barra (o `Home` con foco) vuelve al tamaño automático; también hay un botón
«tamaño automático» en la barra de utilidades. La elección se guarda en `localStorage`
(`cibercp_kbd_kh`) y, mientras haya una manual, deja de seguir al ancho de la ventana.

El rango manual (18–56 px) es más amplio que el automático (26–38 px) a propósito: el piso automático
existe para que el teclado no se vuelva ilegible **solo**, pero si el usuario lo achica a mano es
porque quiere recuperar pantalla, y puede revertirlo con el mismo gesto.

| Tecla | Alto del teclado | |
|---|---|---|
| 18 px | 229 px | mínimo |
| 26 px | 277 px | automático en pantallas chicas |
| 38 px | 349 px | automático en escritorio |
| 56 px | 457 px | máximo |

Achicar de 38 a 18 px devuelve **120 px** de consola. Los ~106 px de barra de arrastre, barra de
utilidades y padding no escalan: son el piso del componente.

Los modificadores tienen **tres** estados, no dos, porque con un mouse no se puede mantener una tecla
apretada: apagado → armado (se aplica a la próxima tecla y se suelta) → trabado (queda hasta soltarlo).
El punto en la tecla distingue armado (hueco) de trabado (lleno). Es el modelo de los teclados de
accesibilidad, y hace innecesarios los botones de combinación fija que había antes.

Las teclas se dibujan con una función de render, **no** con un componente declarado dentro de
`OnScreenKeyboard`: eso último haría que React lo tratara como un tipo nuevo en cada render y
remontara las 104 teclas en cada pulsación.

Para verificar la aritmética del layout sin navegador:

```bash
cd frontend && npx vite-node - <<'EOF'
import { MAIN_ROWS } from './src/features/console/keyboardLayout.ts'
MAIN_ROWS.forEach((r, i) => console.log(i, r.reduce((s, k) => s + (k.w ?? 1), 0)))  // todas deben dar 15
EOF
```

### Mayúsculas y símbolos

El teclado en pantalla trabaja con **keysyms de X11** y la consola mueve **scancodes de PS/2**;
la traducción la hace `features/console/spiceTarget.ts`. Para las letras el huésped infiere el Shift
solo, pero **para los símbolos de la fila superior no**: el keysym `#` (0x23) vive en la misma tecla
que el `3`, así que sin Shift explícito el huésped escribe `3`.

Medido contra el prompt de login de una VM Ubuntu:

| Enviado | Recibido (antes) |
|---|---|
| `VpqAXtM9AxFDD2#7` | `VpqAXtM9AxFDD237` |

Importa mucho porque **todas** las contraseñas Windows que genera el panel tienen formato `Vp…#7`.

`sendText()` en `OnScreenKeyboard.tsx` rodea con Shift-down/Shift-up todo carácter que en un
teclado US lo requiera (`A-Z` y `~!@#$%^&*()_+{}|:"<>?`), y espacia las pulsaciones ~12 ms porque
una ráfaga sin pausa hace que el huésped pierda teclas.

La traducción se verifica sin navegador y sin VM: `cd frontend && npm test` recorre la distribución
que se dibuja —las tres tablas de `keyboardLayout.ts`— y falla si alguna tecla quedó sin scancode.
Es el test que importa, porque una entrada equivocada no rompe nada visible: escribe otra letra
adentro de la VM y se descubre recién cuando alguien aprieta esa tecla.

## Alta de VM: progreso y credenciales de una sola vista

Al confirmar el alta, el asistente **no** deja al usuario en una pantalla propia: abre un diálogo de
progreso y, apenas el backend devuelve el id (~1 s), navega a `/vms/:id` con el diálogo encima. El
diálogo se cierra solo cuando la VM está lista, y se puede ocultar en cualquier momento —ocultarlo no
cancela nada.

El diálogo se monta en el **AppShell**, no en el asistente ni en el detalle: montado en cualquiera de
esas dos páginas, la navegación entre ellas lo desmontaría justo a mitad del aprovisionamiento.

### El progreso es real

`GET /api/vms/:id/provisioning` deduce la fase mirando el sistema, no el reloj:

| Fase | Cómo se determina | % |
|---|---|---|
| `creando` | el dominio todavía no existe en libvirt | 10 |
| `arrancando` | dominio `running`, el guest agent no contesta | 30 |
| `configurando` | agente vivo, pero la IP asignada aún no está adentro | 75 |
| `lista` | agente vivo **y** la IP puesta (o NAT compartida) | 100 |

Cuesta ~20 ms por consulta y el panel la pide cada 3 s mientras el diálogo está abierto.

> **La IP que se compara es la PRIVADA**, que es la que va adentro del huésped —la misma regla que
> gobierna todo el modelo de red—. Estuvo al revés (`ip_address || private_ip`, y `ip_address` es la
> pública) y el efecto era grande: **toda VM creada con IP pública preguntaba por una dirección que
> el huésped nunca iba a tener**, así que se quedaba en `configurando` para siempre, la barra se
> clavaba en 95 %, el diálogo no se cerraba solo y el panel avisaba que «estaba tardando más de lo
> normal» sobre una máquina que ya estaba lista. Hay un test que falla si alguien vuelve a
> invertirlo.

Mientras el panel tiene una operación en curso sobre la VM (`last_known_state = 'provisioning'`), un
dominio apagado **no** se informa como `detenida`: durante una reinstalación queda apagado unos
segundos porque se le está cambiando el disco por debajo, y decir «la VM figura apagada» ahí haría
retroceder la barra en medio de una operación que va bien.

En las VMs Windows la respuesta trae además `credentials`, con el veredicto de la reconciliación de
credenciales. Que la VM esté `lista` y que la contraseña haya llegado al huésped son dos cosas
distintas, y antes la segunda sólo existía en el journal del servidor: el panel mostraba la clave
igual y el usuario se enteraba de que no servía cuando ya no había forma de recuperarla.

Dos decisiones que parecen detalles y no lo son:

- **No hay sondeo TCP de respaldo.** El host no puede abrir conexiones contra sus propias VMs (ver
  «Diagnóstico: el ping desde el host siempre falla»), así que un respaldo así sería código muerto que
  además suma latencia. Cuando el agente no contesta, la respuesta trae `guest_agent: false` y el
  panel lo **dice**, en vez de fingir que puede confirmar el arranque.
- **El relleno cosmético dentro de cada fase lo hace el navegador.** `created_at` vuelve de MariaDB en
  hora local etiquetada como UTC, y con el host en UTC-3 restarla contra `Date.now()` daba 3 horas de
  más: la barra saltaba a su techo al instante. El relleno siempre queda por debajo del piso de la
  fase siguiente, así que nunca adelanta al progreso real.

Medido de punta a punta con una VM Ubuntu 26.04 real: `POST /vms` 1 s, `arrancando` 30 %, `lista` a
los 25 s (verificado adentro del huésped: `sshd` escuchando, `cloud-init status: done`, IP /32 y MTU
1400 puestos).

### Las credenciales

La contraseña inicial y el comando de acceso (`ssh usuario@ip -p puerto`, o el destino RDP en Windows)
se muestran en un cartel al tope de la página de la VM. Viven en un store de Zustand **solo en
memoria**: sobreviven al salto del asistente al detalle, pero se pierden con un F5 o al irse de la
página. Eso es deliberado y además evita dejar la contraseña escrita en el disco del cliente, que es
lo que pasaría con `localStorage` o `sessionStorage`. El backend tampoco puede volver a mostrarla:
guarda solo el hash.

El cartel no se cierra con una X ni haciendo clic afuera: hay que tildar el acuse y recién ahí se
habilita el botón. Es un paso más de fricción que un `<Alert onClose>`, que se cierra sin leer.

El descarte va atado a la **ruta**, no al desmontaje del componente: con el cleanup de un `useEffect`,
React en StrictMode (desarrollo) monta, desmonta y vuelve a montar, y la contraseña se perdería antes
de verse.

## MTU del panel: por qué respondía desde unos hosts y no desde otros

El túnel WireGuard sólo tolera un MSS de **1360**. El clamp que lo garantiza estaba únicamente
en `FORWARD`, es decir para el tráfico de las VMs que **atraviesa** el host. El panel lo termina
el host mismo (`INPUT`/`OUTPUT`), así que quedaba fuera: con `wg0` en MTU 1420, sus respuestas
salían con **MSS 1380** — 20 bytes de más.

En rutas limpias eso pasa; en rutas cuyo camino exige fragmentar, los segmentos se pierden. Y como
la regla catch-all descartaba **todo** el ICMP hacia la IP del panel, los mensajes
*fragmentation needed* nunca llegaban y **PMTUD no podía corregirlo**: un agujero negro clásico.
Con un bundle de 1,1 MB, cualquier carga real dispara segmentos grandes de inmediato. De ahí el
síntoma de "anda desde algunos hosts y desde otros no".

Corregido con tres piezas, todas persistidas en `/etc/wireguard/wg0.conf`:

| Pieza | Qué hace |
|---|---|
| `ip route ... table 100 mtu 1400 advmss 1360` | El kernel corta lo que envía a 1360 y lo anuncia en el SYN-ACK |
| `mangle POSTROUTING -o wg0 -s <ip-panel> ... TCPMSS --set-mss 1360` | Clamp para el tráfico originado por el host, que `FORWARD` no cubre |
| `INPUT -d <ip-panel> -p icmp --icmp-type fragmentation-needed ACCEPT` | Devuelve la vista a PMTUD; va **antes** del `DROP` catch-all |

Verificación rápida de que el MSS sale bien:

```bash
tcpdump -ni wg0 'tcp src port 443 and src host 38.180.185.97 and tcp[tcpflags] & tcp-syn != 0'
# debe mostrar  options [mss 1360, ...]
```

> El clamp global (`POSTROUTING` sin filtro de origen) existe comentado en `wg0.conf`. La regla
> nueva es su equivalente acotado a la IP del panel, para no alterar el tráfico de las VMs.

## Diagnóstico: el ping desde el host siempre falla

La cadena `ip filter INPUT` tiene una regla `iifname "wanip" drop`, puesta a propósito para que las
VMs no puedan alcanzar el host a través de la puerta de enlace. Su efecto colateral es que
**cualquier conexión originada en el host hacia una VM falla**, porque la respuesta entra por
`wanip` y se descarta. No indica un problema de red de la VM.

Para verificar conectividad, usar el guest agent:

```bash
virsh qemu-agent-command --timeout 5 <vm> '{"execute":"guest-get-osinfo"}'
```

Si responde, la VM tuvo red funcionando (el agente se instala por `apt`/`msiexec` en el primer
arranque). El motor de red del panel solo administra la tabla `inet cibercp` y **nunca** escribe en
`ip filter`/`ip mangle`.

## Cuentas: alta, verificación y contraseñas

El panel dejó de ser solo-por-invitación. Hay tres piezas y las tres tienen que estar para que el
alta funcione:

1. **SMTP cargado** en `backend/.env` (`SMTP_HOST` y `MAIL_FROM` como mínimo) **y el servicio
   reiniciado** — se leen al arrancar.
2. **`PANEL_PUBLIC_URL`**, que es la base de los enlaces que viajan por correo. Sale de ahí y
   **nunca** del encabezado `Host` del pedido: tomarlo del encabezado es el ataque clásico de toma
   de cuenta por reset, donde el atacante lo pide para el correo de la víctima mandando
   `Host: atacante.com` y el token viaja a otro lado.
3. **El interruptor de registro**, en Ajustes. Arranca apagado, y `GET /settings/public` lo devuelve
   como `registration_enabled && hay_smtp`: sin correo, el botón "Crear cuenta" ni se muestra.

La lista de dominios aceptados también se edita desde Ajustes. **Vacía significa cualquiera**, no
ninguno: si borrarla matara el registro, el síntoma sería un alta rota sin un mensaje que lo
explique.

Una cuenta sin verificar queda en `status = 'pending'`, y ese solo valor hace que los cinco lugares
que ya exigían `active` la rechacen sin tocar una línea: el middleware, el login, el refresh, el
corte de consolas y el barrido de sesiones.

### Los correos que salen

Están en `email_templates`, en español e inglés, y se editan desde Ajustes con previsualización. El
botón de prueba manda **a tu propia dirección y solo ahí** — aceptar un destinatario convertiría el
panel en un relay de spam autenticado.

El aviso de alta de VM **sí lleva la contraseña**, desde el 2026-08-09. Es un cambio de política:
antes no la llevaba, con el argumento de que mandarla por correo la deja en un buzón para siempre.
Ese costo sigue siendo real y **no tiene mitigación** —quien lea ese correo puede entrar a la
máquina—, y por eso el cuerpo lo dice con todas las letras y pide cambiarla al entrar. A cambio, el
usuario deja de perder el acceso por cerrar una pestaña.

Lo que sí se acotó es la parte que el panel controla: `mail_queue.variables` guarda las variables en
claro, así que las plantillas marcadas `sensible: true` se quedan **sin variables apenas el correo
sale**, en vez de conservarlas los siete días que tarda la poda.

Y son **dos plantillas, no una**: `vm.created.public` y `vm.created.private`. El acceso a una VM
cambia por completo según tenga IP pública o no —los dos accesos habilitados, o sólo el privado— y
el motor de plantillas es `{{variable}}` a secas, sin condicionales. Con dos plantillas cada texto
se edita por separado desde Ajustes y ninguna promete un acceso que no existe.

### Un correo entregado no se reintenta nunca

Es la regla que gobierna `drainOnce`, y existe porque el 2026-08-09 no existía y salió caro.

`olvidarVariables` —la mitigación que borra la contraseña de la cola apenas el correo sale— escribía
`variables = NULL` sobre una columna `TEXT NOT NULL`, y lo hacía **en el mismo `UPDATE` que marcaba
la fila como enviada, después del `sendNow`**. O sea que en las tres plantillas sensibles el marcado
fallaba **siempre**: el correo ya había salido, la fila volvía a `pending` y el mismo aviso de alta
se entregaba de nuevo. Al agotar los cinco intentos fallaba también el `UPDATE` del `catch`, que
llevaba el mismo `NULL`; la excepción se escapaba de `drainOnce` y la fila quedaba clavada en
`sending`, de donde `recuperarColgados` la devolvía a `pending` cada diez minutos. **Sin estado
terminal, el correo se entregaba indefinidamente**: ocho copias de un mismo mensaje antes de que se
cortara a mano, camino a unas 576 por día y a una lista negra.

Cuatro cambios, y el orden importa menos que el criterio:

- **`entregado` se levanta apenas `sendNow` resuelve**, y el `catch` lo mira antes que nada. Pasado
  ese `await` el mensaje está en el buzón del destinatario y ningún error posterior lo deshace: lo
  único que se puede hacer con esa fila es dejarla terminal.
- **Entre el envío exitoso y el marcado no corre nada que pueda fallar.** El olvido de las variables
  se mudó a su propia sentencia, con su propio manejo de error, y escribe `'{}'` en vez de `NULL`. Si
  el olvido falla se pierde la mitigación de ese correo, que es un problema chico; que se duplique la
  entrega es un problema grande.
- **`recuperarColgados` cuenta como intento.** Antes no lo hacía, y esa omisión es la que convertía
  «puede duplicar un correo» —un costo aceptado a propósito— en «lo duplica para siempre».
- **Ninguna fila puede tirar abajo la pasada entera.** Una envenenada tapaba a todas las que venían
  atrás.

`backend/test/mailQueue.test.js` fija las dos mitades: que un fallo posterior a la entrega no
reencole, y que un fallo real de SMTP sí reintente.

## Temas e idioma

Siete temas (`Google Cloud` claro y oscuro, `Neón violeta`, `Terminal`, `Synthwave`, `Brasa`,
`Hielo`), guardados por usuario. El idioma —español o inglés— también, y alcanza a los mensajes de
error del servidor: el panel manda `Accept-Language` y el backend los renderiza.

Los dos se eligen desde Perfil **y desde la barra de las pantallas sin sesión** (login, registro,
verificación, recuperación). Estaban solo en Perfil, o sea detrás del login: quien llegaba a la
pantalla de ingreso con el idioma o el tema equivocados no tenía forma de arreglarlo hasta después
de entrar. Lo que se elige ahí se guarda en el dispositivo, y en el **registro viaja al alta**, así
que la cuenta nueva nace con esa preferencia en vez de con el valor por defecto de la columna.

**El tema arranca solo según el sistema operativo.** Si nadie eligió nada, se resuelve con
`prefers-color-scheme`: oscuro va a `gcp-dark`, claro a `gcp-light`. Es el mismo escalón que el
idioma ya tenía con `navigator.languages`, y que al tema le faltaba —caía siempre al claro, así que
quien tiene el sistema en oscuro recibía una pantalla blanca.

Lo detectado **no se guarda**, y eso es lo que hace que «automático» sea automático: si se guardara,
el panel dejaría de seguir al sistema apenas se abre una vez. La ausencia de la clave *es* el
centinela de «nadie eligió», igual que con el idioma. Mientras dura, un listener de `matchMedia`
sigue al sistema en vivo: cambiarlo con la pestaña abierta se ve al instante.

La cadena de precedencia, de mayor a menor:

    cuenta (/auth/me)  →  localStorage  →  sistema operativo  →  gcp-light

La cuenta gana a propósito. Lo contrario haría que tocar el tema en el login le cambiara la
configuración guardada a la próxima persona que entre en esa máquina. Consecuencia a conocer: una
cuenta creada antes de esto tiene `gcp-light` por el default de la columna, no porque alguien lo
haya elegido, así que con el sistema en oscuro el login sale oscuro y al entrar pasa a claro. Se
arregla eligiendo un tema en Perfil, una vez.

Los textos del panel se pueden **pisar desde la pantalla de administración** sin tocar el servidor.
Y por eso existe la vía de escape: **`?i18n=off` en la URL ignora todos los textos personalizados**.
Sin ella, dejar vacío el texto del botón "Ingresar" te deja afuera del panel sin forma de arreglarlo.

El tema se guarda en `localStorage` y no en `sessionStorage` donde vive la sesión. Es deliberado: si
muriera con ella, cada login sería un destello blanco antes de que llegue la preferencia del
servidor. En una máquina compartida, quien entra ve el tema del anterior por unos 200 ms —salvo que
el anterior nunca haya elegido nada, y entonces no dejó ninguna clave y el que llega arranca con
**su** sistema operativo.

El destello se ataja antes de que baje el JavaScript con un `<script>` en `index.html` que pinta el
fondo. Lee el color ya resuelto (`cibercp_theme_bg`) para no tener que conocer el catálogo, y si no
hay ninguno consulta `prefers-color-scheme` y elige entre los fondos de los dos temas por defecto.
Esos dos hex son la única cosa del catálogo duplicada en el HTML, y siguen siendo dos aunque los
temas lleguen a veinte: `theme/catalog.ts` lo avisa al lado de cada valor.

## Soporte

Tickets con hilo, adjuntos y asociación opcional a una VM, en `/soporte`. Quien tiene
`support.manage` ve la bandeja de todos y puede escribir **notas internas**, que el dueño del ticket
no ve nunca — ni en el hilo ni bajando el archivo directo.

Los tickets no se borran: son el registro de una conversación con un cliente, y es lo que hace falta
cuando hay una disputa. Cerrar los saca de la bandeja.

Los avisos van a `app_settings.support_email`; si está vacío, no se inventa un destinatario: se
registra por consola una vez y el ticket se abre igual.

**Adjuntos**: hasta 3 por mensaje. Imágenes (PNG, JPEG, WebP) y documentos (PDF, `.xls`, `.xlsx`,
`.zip`, `.rar`). Van como data-URL dentro del JSON, no por multipart, y se guardan como blob en la
base. La imagen la recomprime el navegador antes de subirla y no puede pasar de 512 KB; el documento
va tal cual —ya viene comprimido, recodificarlo lo rompería— y llega hasta 5 MB, con un tope de
~5,5 MB para la tanda completa.

El tipo se decide **por los bytes**, no por lo que declara el cliente, y lo declarado tiene que
coincidir. La única excepción es la familia ZIP: un `.xlsx` *es* un zip, así que ninguna firma los
separa; ahí los bytes fijan la familia y la extensión elige adentro. Al servir, todo va con
`Content-Disposition: attachment`, `nosniff` y una CSP que lo aísla, así que nada se abre dentro del
panel.

Esas dos rutas son las únicas de la API que aceptan un cuerpo de 8 MB en vez de 1 MB — hay que
acompañarlo con `client_max_body_size` en el vhost de la API (ver `deploy/nginx/api.conf.example`).
Si el que corta es nginx, la respuesta es HTML y el panel la muestra como "UNKNOWN".

## Capacidad del host: el tope de la clase no es el tope del servidor

Son dos preguntas distintas y hacen falta las dos: `presupuesto.evaluar` (¿le
queda lugar a ESTA clase?) y `hostCapacity.assertCabe` (¿el host lo sostiene?).
Ninguna implica a la otra — un presupuesto mal puesto puede prometer más hierro
del que hay, y el host es el que tiene la última palabra. Van juntas, en ese
orden, dentro de la transacción del alta.

Los topes viven en `capacity_settings` (fila única) y se editan en **Ajustes → Capacidad**, con el
valor real del host al lado de cada campo. Los valores iniciales salen del hierro medido el
2026-08-09.

### La RAM no se sobresuscribe, y no es una preferencia

Este host **no tiene swap**. Vender memoria que no existe no degrada: hace que el OOM killer elija
un proceso `qemu`, o sea que la VM de un cliente se cae de golpe y sin aviso. Por eso
`max_memory_mb` es 152 GiB sobre 186 físicos, y por eso `evaluar()` acota el tope configurado
contra la RAM real aunque alguien escriba 900000 en la pantalla.

La CPU sí se sobresuscribe (48 sobre 32 hilos): se reparte en el tiempo, y agotarla degrada. Aun
así hay un techo absoluto de 4 vCPU por hilo real, para que un 480 en vez de 48 no convierta el
host en uno que acepta todo.

### El disco se mide dos veces, y hacen falta las dos

`diskImage.cloneFromTemplate` clona con backing file: las dos VMs de hoy **prometen 500 GiB y
ocupan 12**. Esa diferencia se cierra sola con el tiempo, sin que nadie cree nada.

Entonces `max_disk_gb` contesta «¿puedo seguir prometiendo?» y `min_free_disk_gb` contesta «¿queda
lugar de verdad?». Un host puede fallar cualquiera de las dos con la otra en verde: prometido al
tope y vacío recién instalado, o prometido a la mitad y lleno porque los huéspedes crecieron.
Sacar cualquiera de las dos deja un agujero distinto, y el segundo no se deduce de ninguna suma.

### Al editar se mide el delta, no el tamaño final

Los recursos que la VM ya tiene están contados en lo comprometido. Pedirlos de nuevo los cobraría
dos veces: una VM de 8 vCPU a la que se le suma 1 aparecería pidiendo 9. Achicar pasa siempre y
sin caso especial — un delta negativo cumple la comparación solo.

### Se cuentan TODAS las VMs

La suma no filtra por `managed`, ni por `billing_exempt`, ni por estado. Una VM adoptada ocupa el
mismo hierro que una creada por el panel, una exenta también, y una apagada tiene el disco
reservado igual. Filtrar cualquiera sería contar de menos justo donde el error es invisible: el
número seguiría cerrando en la pantalla y el host se quedaría sin lugar.

## Anti-bots: el límite por IP no frena a quien rota direcciones

`express-rate-limit` cuenta por `req.ip`, así que acota a quien insiste desde una dirección y no
hace nada contra un bot con IPs rotativas. Los cuatro formularios anónimos —entrar, crear cuenta,
reenviar verificación y recuperar contraseña— piden además un **reCAPTCHA v3**, que es invisible.

Los dos siguen haciendo falta: el captcha no frena a un humano decidido y el rate limit no frena a
mil IPs distintas.

### Se verifican cuatro condiciones, no `success`

Es el error clásico de v3 y **no da ningún síntoma**: el captcha queda instalado, el formulario
pide el token, Google lo valida... y no rechaza nada. Pasa porque v3 devuelve `success: true` para
cualquier token bien formado y deja la decisión del lado del sitio.

1. `success`.
2. **`score >= RECAPTCHA_MIN_SCORE`** — la que de verdad rechaza.
3. **`action` igual a la esperada** — sin esto, un token pedido en el login (que cualquiera saca a
   mano, mil veces) sirve para registrar mil cuentas.
4. `hostname` dentro de `PANEL_PUBLIC_URL`.

### Si Google no contesta, se rechaza

`RECAPTCHA_FAIL_OPEN=false` por defecto. Es incómodo —una caída suya bloquea también el «olvidé mi
contraseña»— y va así porque el motivo de tener captcha es el spam, y fallar abierto deja una
ventana de barra libre justo cuando nadie está mirando. Es una variable y no una constante
precisamente para poder invertirlo en el momento, sin desplegar.

### Sin claves, el captcha no existe

Ni el frontend inyecta el script de Google ni el backend pide el token. Mismo trato que el SMTP:
la funcionalidad se ofrece si está configurada. Activarlo son dos variables y un reinicio.

El token se pide **en el submit** y no al montar el formulario: dura dos minutos y es de un solo
uso, así que precargarlo le daría «no pudimos verificar que no seas un robot» a cualquiera que
tarde en escribir la contraseña — sobre credenciales correctas, e imposible de diagnosticar desde
el otro lado.

## Próximos pasos

- **`docs/openapi.yaml` sigue congelado en la Fase 1 y ya le faltan tres subsistemas enteros**
  (capacidad y pagos). El archivo lo avisa arriba de todo y no se lo parchea de a
  pedazos a propósito: media spec al día y media mintiendo es peor que una que dice que no hay que
  creerle. La referencia viva es `docs/api.md`. Rehacerlo es un trabajo propio.
- **Nadie mira la capacidad del host salvo quien entre a Ajustes.** El día que el disco real se
  acerque a `min_free_disk_gb`, el primer aviso va a ser un alta rechazada. Un correo al superadmin
  al cruzar un umbral es media hora de trabajo y evita enterarse por un cliente.
- **Los pagos que quedan `pending` para siempre no se limpian solos.** Si alguien abandona el
  checkout, la fila queda ahí. No molesta —el historial es del usuario y dice «pendiente»— pero
  falta un barrido que los pase a `expired` a los N días, como hace la poda de `mail_queue`.
- **El captcha no cubre los formularios con sesión.** Los tickets de soporte tienen sólo el límite
  por IP que se les agregó. Alcanza mientras el registro esté frenado; si alguna vez se abre el alta
  sin verificación, hay que revisarlo.
- **El build de plantillas de la rama cliente de Windows no termina solo.** Llega al escritorio y
  hay que disparar `setup.ps1` a mano con `type-into-vm.sh`. Se probaron los dos mecanismos que
  Windows ofrece (`FirstLogonCommands` y `SetupComplete.cmd`) y ninguno se ejecuta en una
  instalación fresca desde medio; el detalle está en `docs/plantillas.md`. No bloquea nada —las
  plantillas se arman una vez— pero es el paso manual que queda en todo el sistema.
- **La reinstalación usa siempre la misma plantilla.** Cambiar de sistema operativo sigue
  requiriendo borrar la VM y crearla de nuevo. Permitir elegir otra plantilla implica revalidar
  `min_disk_gb`/`min_memory_mb` y actualizar `os_family`; nada de eso es difícil, pero es trabajo
  propio y no hacía falta todavía.
- **En Windows la contraseña sólo se puede restablecer con la VM encendida.** Es una limitación
  de Windows, no del panel (ver la sección «Restablecer la contraseña de una VM»). Si alguna vez
  hace falta cubrir la VM apagada, la única vía sin dejar una puerta trasera permanente sería
  arrancarla en segundo plano y usar el agente, con el progreso informado aparte.
