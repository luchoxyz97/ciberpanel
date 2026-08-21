# LuchoVMs

Panel web para administrar máquinas virtuales KVM sobre este host, con RBAC, créditos y planes, catálogo de plantillas y consolas web. Especificación original en `/root/vpscp.md`.

**Estado: Fases 1-4 en producción.** Backend Node/Express (RBAC, ABMs, motor de VMs vía libvirt, motor de red/NAT/firewall por VM, créditos y facturación por hora) corriendo como servicio systemd (`vpscp-backend`), y frontend React/MUI completo desplegado. Acceso tanto por LAN como público vía `vms.luchoxyz97.com` / `api-vms.luchoxyz97.com` (ver "Acceso al panel" más abajo).

---

## Estructura

```
/opt/vpscp
├── backend/
│   ├── src/
│   │   ├── config/        index.js (env) · rbac.js (roles y permisos)
│   │   ├── db/            knex.js
│   │   ├── middleware/    auth · validate · audit · errorHandler
│   │   ├── routes/        auth · roles · users · templates · plans · billing
│   │   │                  ipPool · vms · networkBridges · network · audit · settings
│   │   │                  quotes (presupuestos: preview, ABM y PDF)
│   │   ├── services/      vmProvisioning (alta, edición, REINSTALACIÓN, baja)
│   │   │                  cloudInit (seed NoCloud) · libvirtXml/Domain · diskImage
│   │   │                  billing (créditos, planes, cobro por hora)
│   │   │                  trialAccounts (cuentas de prueba: sus cuatro límites)
│   │   │                  networkEngine · nftGenerator/Apply · osDetect · guestAgent
│   │   │                  guestNetwork → linuxNetwork/windowsNetwork (red del huésped)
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
│   │   │                  wgEngine/wgConfig/wgKeys · vpnAllocator/vpnEligibility
│   │   │                  cotizables (registro de conceptos cotizables)
│   │   │                  quoting (motor de presupuestos) · quotePdf
│   │   │                  supportTickets · promoCodes · avatars · authTokens
│   │   │                  vmUsage (consumo real) · spiceProxy · serialConsole · consolePipe
│   │   │                  consoleTickets · hostInventory · hostRoute
│   │   ├── utils/         errors · http
│   │   ├── app.js
│   │   └── server.js
│   ├── assets/fonts/      DejaVu, embebida en el PDF de los presupuestos
│   ├── migrations/        57 migraciones Knex
│   ├── seeds/             roles+permisos · superadmin · plantillas · adopción · bridges
│   │                      migración a gestionadas · planes y precios · plantillas de correo
│   ├── scripts/           create-admin.js (primer superadmin — la única puerta)
│   │                      import-ips.js (carga masiva del pool, manual)
│   │                      backfill-legacy-ports.js (puertos de las VMs pre-panel)
│   ├── knexfile.js
│   └── .env               (no versionado — ver .env.example)
├── deploy/                Todo lo necesario para levantarlo en otra máquina
│   ├── install.sh         Instalador de una pasada sobre Debian 13 limpio
│   ├── backup.sh          Base + .env + red del host + XML de los dominios
│   ├── restore.sh         Restauración sobre una instalación nueva
│   ├── vpscp-backend.service
│   ├── nginx/             Vhosts de ejemplo (panel y API)
│   └── network/           Plantillas de los bridges wanip y vmlan
├── templates/             Generacion de plantillas (scripts + guia operativa)
│   ├── README.md          Que correr y en que orden
│   ├── fetch-linux.sh     Descarga y verifica las imagenes cloud de Linux
│   ├── fetch-payload.sh   Baja cloudbase-init y los drivers virtio
│   ├── make-unattend.sh · build-windows.sh · type-into-vm.sh
│   └── payload/           setup.ps1 · SetupComplete.cmd · configs de cloudbase-init
├── docs/
│   ├── instalacion.md     Instalar desde cero y reinstalar tras formatear
│   ├── api.md             Esquema REST, permisos por endpoint, modelo de datos
│   ├── plantillas.md      Cómo armar plantillas Linux y Windows
│   ├── runbook-network.md Deny-by-default: qué filtra, cómo se verifica, rollback
│   └── openapi.yaml       OpenAPI 3.1 (DESACTUALIZADO — ver el aviso adentro)
└── frontend/              Vite + React + TS + MUI v6 (deployado en /var/www/vpscp-frontend)
    └── src/
        ├── theme/theme.ts  Lenguaje visual de Google Cloud -- tocar ACA, no en las páginas
        ├── layout/         AppShell (barra + cajón colapsable)
        ├── shared/         Lo que estaba copiado 3+ veces: queryKeys (claves canónicas),
        │                   errorMessage, constants, format, useToast, ErrorAlert,
        │                   PageHeader, conCola, useDebounced, useWindowFocused
        │                   tarifas (la fórmula de precio, antes copiada en el alta)
        │                   CtaPresupuesto (la leyenda, en shared para no arrastrar
        │                                   el chunk del simulador al alta de VM)
        ├── auth/           store · AuthGuard · useAuthMe (reconciliación de sesión)
        └── features/search/ Buscador global de la barra

/var/lib/libvirt/
├── templates/             Imágenes base .qcow2 del catálogo
├── isos/                  ISOs de instalación (Windows, virtio-win)
└── build/                 Automatización del armado de plantillas Windows
    ├── make-unattend.sh   Genera autounattend.xml + ISO de respuestas
    ├── build-windows.sh   Define y arranca la VM de build desatendido
    ├── type-into-vm.sh    Tipea por virsh send-key. NO es solo un rescate: en la
    │                      rama cliente de Windows el build SIEMPRE termina acá
    │                      (ver docs/plantillas.md)
    └── payload/           setup.ps1 · SetupComplete.cmd · cloudbase-init.conf
                           CloudbaseInitSetup_x64.msi
```

## Puesta en marcha

> **¿Instalación desde cero, o reinstalar después de formatear?** Está todo en
> **`docs/instalacion.md`**: `deploy/install.sh` hace el software en un paso, y el manual cubre lo
> que el script no puede adivinar —el túnel, los bridges, las rutas— que es lo que de verdad lleva
> tiempo. Respaldo y restauración: `deploy/backup.sh` y `deploy/restore.sh`.

Lo de abajo es el ciclo de trabajo sobre una instalación que ya existe.

```bash
cd /opt/vpscp/backend
npm install
npm run migrate
npm run ips:import -- --from-wireguard --apply   # carga inicial del pool (opcional)
npm run seed                                     # catálogos iniciales (roles, planes, bridges)
# ^ o solo los permisos, que es lo que hace falta cuando una versión agrega uno
#   (la última: `network.mode.manage`). Sin esto, la pantalla que lo usa da 403:
#   npx knex seed:run --specific=01_roles_permissions.js
node scripts/create-admin.js --email vos@ejemplo.com   # primer superadmin
npm start                                        # http://192.168.15.2:8080
```

El pool se carga antes del seed para que las VMs adoptadas queden enlazadas a su IP. Si preferís cargarlo desde el panel, corré el seed igual: las VMs se adoptan sin IP y se les asigna después.

En producción, `npm start` no se corre a mano: lo gestiona el servicio systemd `vpscp-backend`
(`systemctl status|restart vpscp-backend`, logs con `journalctl -u vpscp-backend -f`), habilitado
para arrancar solo en cada boot (`systemctl enable`).

Comprobación rápida:

```bash
curl -s http://192.168.15.2:8080/api/health          # LAN, directo
curl -s https://api-vms.luchoxyz97.com/api/health    # público, vía nginx
```

### Frontend

`npm run build` deja el resultado en `frontend/dist`, pero **nginx no sirve desde ahí**: sirve desde
`/var/www/vpscp-frontend`. Compilar sin publicar deja el panel viejo en vivo sin ningún síntoma
visible, así que son un solo paso:

```bash
cd /opt/vpscp/frontend
npm run build
rsync -a --delete dist/ /var/www/vpscp-frontend/
grep -o 'assets/index-[A-Za-z0-9_-]*\.js' /var/www/vpscp-frontend/index.html   # debe coincidir con dist/index.html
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

El panel ya **no** es solo-LAN: además del acceso directo por `http://192.168.15.2:8080` (backend)
y el dev server del frontend, hay acceso público real:

| | |
|---|---|
| Frontend | `https://vms.luchoxyz97.com` — build de Vite servido por nginx desde `/var/www/vpscp-frontend` |
| API | `https://api-vms.luchoxyz97.com` — nginx hace reverse proxy a `http://192.168.15.2:8080` (backend) |
| IP dedicada | `38.180.185.97` — asignada al **host** (no a una VM), reservada en `ip_pool` (`status='reserved'`) para que el panel no la ofrezca nunca a una VM |
| TLS | Let's Encrypt vía certbot, renovación automática (`certbot.timer`), aviso de vencimiento a `lucianoahelguero@gmail.com` |
| Firewall de esa IP | Restringida a `tcp/80,443` únicamente (`iptables INPUT`, ver `/etc/wireguard/wg0.conf`) — ningún otro puerto del host (SSH incluido) se expone por ahí |

Esta IP se gestiona igual que las otras del bloque (rutas `PostUp`/`PreDown` en `wg0.conf`), pero como
**dirección propia del host** (`ip addr add .../32 dev wanip`) en vez de ruta hacia una VM, más el
marcado `OUTPUT -s 38.180.185.97 -m addrtype ! --dst-type LOCAL` para que la respuesta salga por el
túnel (`fwmark 1` → tabla 100 → `wg0`) sin romper el tráfico local del propio host hacia sí mismo.

El `BIND_ADDR` del backend (`.env`) sigue en `192.168.15.2` (LAN) — nginx le hace proxy a esa misma
IP:puerto, no a `127.0.0.1`, porque el backend no escucha en loopback.

### Cloudflare

Los dos nombres van **proxeados** por Cloudflare (nube naranja). El origen sigue siendo alcanzable
por IP: el proxy es por el CDN y por no publicar el panel a un escaneo de puertos, **no** para
esconder `38.180.185.97`, que queda expuesta igual por el endpoint de la VPN wg2 (UDP 29000, escrito
en el `.conf` de cada cliente) y por los puertos publicados de las VMs. Cloudflare solo cubre
HTTP/HTTPS; TCP/UDP arbitrario es Spectrum, de pago.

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
   que no matchea nunca porque nginx hace `proxy_pass` a `BIND_ADDR:8080`, no a loopback.

Antes de esto, **las 463 filas que tenía `audit_log` estaban todas con `192.168.15.2`** y los 20
logins por 15 minutos eran un cupo global: veinte intentos fallidos dejaban afuera a todos.

El orden importa: confiar el hop de nginx (3) sin las otras dos es **peor** que no arreglar nada,
porque cualquiera manda un `X-Forwarded-For` a gusto y se saltea el límite. Se comprueba mandando un
XFF falso y mirando qué quedó en `audit_log` — tiene que quedar la IP real, no la inventada.
Cloudflare, además, rechaza con 403 a quien intente fijar `CF-Connecting-IP` por su cuenta.

## Infraestructura de este host

> Esta tabla describe **este** host, que corre en modo `provider`. La otra topología soportada —NAT
> puro sobre una red privada, sin ninguna IP pública— está en «Modo de operación», más abajo.

| | |
|---|---|
| Hipervisor | KVM/QEMU vía libvirt (`qemu:///system`) |
| Bridge de VMs | `wanip` — sin puertos físicos, MTU 1400 |
| Gateway de las VMs | `10.0.0.3` (dirección del host en el bridge, on-link) |
| Salida a internet | WireGuard `wg0` → peer `38.180.185.94:21937`, routing por `fwmark 1` / tabla 100 |
| IPs públicas | 17 `/32` **no contiguas**, ruteadas al bridge desde los `PostUp` de `/etc/wireguard/wg0.conf`. Dos están `reserved` en el pool y nunca se entregan: la del host y la de salida NAT. Cuál es la de salida se elige con un check al editar la IP; la fuente de verdad es `network_bridges.nat_gateway_ip` |
| Pool del panel | Tabla `ip_pool` — es la fuente de verdad, independiente de `wg0.conf` |
| Base de datos | MariaDB, base `luchovm` en `127.0.0.1:3306` |
| Pools libvirt | `default` (discos) · `ISOs` · `templates` (vacío) |

El MTU 1400 y el MSS clamp a 1360 vienen impuestos por el túnel WireGuard: cualquier VM que use un MTU mayor va a tener conexiones que se cuelgan.

**El panel no lee ni modifica `wg0.conf`, ni toca las reglas de firewall del host.** El pool vive en la base y se administra desde el panel; el ruteo real vive en `wg0.conf` y se administra a mano. Son dos cosas separadas: agregar una IP al pool no la rutea, y hay que sumar su `ip route add <ip>/32 dev wanip` aparte.

Para la carga inicial o lotes grandes está `scripts/import-ips.js`, una herramienta manual y puramente aditiva (nunca modifica ni resucita lo que borraste desde el panel):

```bash
npm run ips:import -- --ips 1.2.3.4,5.6.7.8 --apply
npm run ips:import -- --from-file ips.txt --apply
npm run ips:import -- --from-wireguard           # simulación; agregá --apply para escribir
```

## Modo de operación: proveedor o laboratorio

Todo lo que sigue en «Infraestructura de este host» y «Modelo de red vigente» describe **una**
topología: un túnel WireGuard por el que llegan 17 IPv4 públicas, un bridge `wanip` con rutas /32,
ruteo por marca y un techo de puerto impuesto por esa red. Nada de eso existe en un hipervisor común
de casa —y sin embargo el resto del producto (planes, créditos, plantillas, consolas, VPN, soporte,
presupuestos) funciona ahí exactamente igual.

El panel tiene entonces **dos modos de operación**, y se alternan desde
**Administración → Ajustes → Modo de operación** (permiso `network.mode.manage`, solo superadmin):

| | `provider` | `homelab` |
|---|---|---|
| IPs públicas | pool de `/32` en `ip_pool`, una por VM | **ninguna. No hay pool.** |
| Salida a internet de las VMs | `snat` a una pública conocida, por `wg0` | `masquerade` por la NIC del host |
| Ruteo | `fwmark 1` → tabla 100 → `wg0` | la única ruta por defecto del host |
| Publicar un puerto | en la IP pública de **esa** VM | en **la dirección del host en la LAN**, la misma para todas |
| Colisión de puertos | imposible (cada VM tiene su IP) | el puerto es único en todo el panel |
| Techo de puerto | 35565 (lo impone la red) | 65535 |
| Llegar desde internet | lo decide el panel | lo decide **tu router**, reenviando el puerto |
| MTU de la VPN | 1340 (viaja dentro de `wg0`) | 1420 |

**El modo por defecto es `provider`, y una instalación existente no cambia en nada al desplegar
esto.** La migración deja `operation_mode='provider'` y todas las columnas nuevas en `NULL`, y cada
`NULL` resuelve al valor que el código tenía escrito a mano: el `oifname "wg0"` de `nftGenerator`, el
`PUBLIC_PORT_MAX` y el `VPN_ENDPOINT_HOST`/`VPN_MTU` del `.env`. Se verificó de la forma que
importa: **el ruleset generado por el código nuevo sobre esta base es byte a byte idéntico al
`/etc/vpscp/rules.nft` que estaba vigente**.

### Qué configura el operador, y por qué está en la base y no en el `.env`

Todos los campos tienen hoy un equivalente en variables de entorno. El problema no es dónde viven
sino que **alternar de modo significa cambiarlos todos juntos y de forma coherente**: un `.env` a
medio editar deja el panel diciendo que es un laboratorio mientras genera reglas de proveedor. En la
fila única de `network_settings` son una transacción, se editan desde el panel y el código tiene un
solo lugar donde preguntar —`networkSettings.getPerfilDeRed()`.

| Campo | Para qué | Vacío significa |
|---|---|---|
| `uplink_interface` | Por dónde sale el host a internet. Acota el `masquerade`/`snat`. | `wg0` |
| `publish_address` | La IP del host en la LAN. Ahí publican las VMs que no tienen una propia. **Tiene que ser una IPv4**: va literal adentro de un `ip daddr` de nftables. | — (obligatorio en laboratorio) |
| `public_hostname` | Con qué dirección se llega **desde internet**: un dominio o un DDNS. Es de exhibición, **nunca entra al ruleset**. | el panel anuncia la de la LAN |
| `trusted_cidrs` | Redes que llegan a las VMs sin puerto publicado, como una VPN. | nadie |
| `public_port_max` | Techo de puerto publicable. | 35565 / 65535 según el modo |
| `reserved_host_ports` | Puertos de **otros** servicios del host que el panel no debe entregar. | solo los del panel |
| `vpn_endpoint_host` | El `Endpoint` de los `.conf` de la VPN. Típicamente un DDNS. | `VPN_ENDPOINT_HOST` |
| `vpn_mtu` | El `MTU` de esos mismos `.conf`. | `VPN_MTU` / 1420 |

Los dos primeros son **obligatorios** para pasar a laboratorio y el `PUT` los exige: sin la interfaz
de salida las máquinas se quedan sin internet, y sin la dirección de publicación no hay dónde
publicarles un puerto. Cualquiera de los dos faltando deja un panel que desde la pantalla se ve
igual que uno que funciona.

La pantalla ofrece las interfaces del host con sus IPv4 (`GET /network/host-interfaces`, que lee
`ip -j -4 addr`) en vez de pedir que se escriban a mano. No es comodidad: un nombre de interfaz mal
tipeado **no falla al guardar**, falla después, con el `masquerade` acotado a algo que no existe y
nada que lo relacione con ese formulario. Por lo mismo, guardar devuelve `warnings` cuando la
interfaz no existe en el host, cuando la dirección de publicación no está puesta en ninguna
interfaz, y cuando quedan VMs con IP pública o en el bridge legacy.

### Dos direcciones, y son dos cosas distintas

`publish_address` es donde el **firewall recibe** y tiene que ser una IPv4: se interpola cruda en
`ip daddr … dnat to …`, y nftables no sabe re-resolver un nombre. Uno que no resuelva no rompe una
regla: **invalida el ruleset completo** al validar, `nftApply` deja la tabla vigente intacta y el
panel cree que aplicó.

`public_hostname` es lo que el panel **le dice a una persona**, y por eso sí acepta un nombre. Se
usa en la información de conexión, el `.rdp` y el correo de alta; el generador de reglas ni lo
recibe, y hay un test que comprueba que no aparece en el ruleset.

Hacen falta las dos porque el router hogareño típico no hace NAT loopback: desde la casa el nombre
público puede no resolver hacia adentro, y desde afuera la dirección de la LAN no funciona nunca. El
panel muestra las dos etiquetadas cuando difieren.

El panel **no mantiene el registro DDNS** —no guarda tokens ni escribe en Cloudflare o DuckDNS—. Lo
único que hace es decir, al guardar, a qué dirección resuelve hoy, para que un nombre mal tipeado se
vea en el acto.

### NAT, con direcciones de la LAN opcionales

Toda VM nace en el bridge NAT con su privada fija y sale a internet por `masquerade`. Se llega a
ella por cuatro caminos:

1. **La consola del panel** (la gráfica y la terminal serie), que anda aunque la VM no tenga red.
2. **Un puerto publicado**, que sale en `publish_address:<puerto>`. El puerto de acceso (22/3389) se
   sortea al crear la VM igual que en proveedor —pero ahí el sorteo esconde el puerto de los
   escaneos de internet, y acá es **la única forma de que cada máquina tenga el suyo**: todas
   publican sobre la misma dirección, así que el 22 le puede tocar a una sola.
3. **Una dirección de la propia LAN**, si el operador cargó un rango al pool. Ahí la VM deja de
   compartir la del servidor: publica sobre la suya y dos máquinas pueden tener las dos el 443. Es
   el mismo modelo de IP dedicada del modo proveedor —incluido su `default-deny` por máquina: se
   abren los puertos que se publican, no todos—, con la diferencia de que el host **toma** la
   dirección en su NIC (`ip addr add <ip>/32`) para responder su ARP, en vez de rutearla a un
   bridge. Antes de aceptar una, el panel pregunta por ARP si ya hay alguien usándola y se niega si
   contesta alguien.
4. **La VPN**, o una red de confianza, que llegan a la máquina entera.

Para que una red de confianza funcione hace falta algo que el panel no puede hacer: **una ruta en tu
router** hacia la subred de las VMs (`ip route add 172.20.0.0/24 via <ip-del-host>`). Sin eso, los
equipos de la casa mandan ese tráfico a su gateway y nunca llega. El panel lo documenta y no lo
intenta: no administra el router de nadie.

Tampoco hay **NAT loopback**: desde adentro de una VM no se llega a otra por
`publish_address:<puerto>` —el paquete vuelve por el bridge y la respuesta sale con la privada, que
no es la dirección a la que el cliente escribió. Es el mismo comportamiento de cualquier router
hogareño. Entre VMs propias se usa la IP privada directamente, que ya está permitida.

### Lo que se apaga, y lo que no se borra

Alternar a laboratorio **no le saca la IP pública a nadie**: las filas de `ip_pool` y los
`vms.ip_pool_id` quedan como estaban, y volver a proveedor los devuelve tal cual. Lo que se apaga es
su **uso**: `nftGenerator` vacía `legacyVms` y `natVmsConPublica` en laboratorio, porque emitir su
`snat to <pública>` pondría un origen que ese host no tiene —el kernel acepta la regla sin chistar y
las conexiones salen y no vuelve nada, con un síntoma que no apunta a ningún lado.

Del lado del panel: la pantalla del pool se conserva pero explica el modo y apaga las escrituras
(`assertPoolAdministrable` las rechaza igual en el backend), el ítem «IPs públicas» sale del menú, y
el asistente de alta reemplaza el checkbox de IP pública por la explicación de cómo se llega a la
máquina —un control deshabilitado que hay que leer y descartar en cada alta es peor que no tenerlo.

El rechazo de una IP pública tiene **su propio mensaje** (`errors.vm.publicIpNotInHomelab`) y no
reusa el de «la oferta está apagada». Aquel dice «por el momento», porque el operador puede volver a
encenderla; acá no hay ninguna dirección que esperar, y prometerla mandaría a la gente a abrir un
ticket por algo que no va a pasar. Por lo mismo hay una tercera plantilla de correo de alta,
`vm.created.homelab`: la pública promete «desde internet» y la privada asegura que no se llega desde
afuera y ofrece agregar una IP pública que ese panel no tiene para dar.

### El firewall, lado a lado

```
PROVEEDOR                                  LABORATORIO
postrouting                                postrouting
  saddr <privada> oifname "wg0"              saddr <subred> oifname "eno1"
    snat to <pública de la VM>                 masquerade
  saddr <subred> oifname "wg0"
    snat to <pública del bridge>

premark                                    premark
  iifname "vmlan" daddr != @internos         (vacía: hay una sola ruta por defecto)
    meta mark set 1

prerouting                                 prerouting
  daddr <pública de la VM> dport N           daddr <publish_address> dport N
    dnat to <privada>:<puerto>                 dnat to <privada>:<puerto>
```

El resto —el aislamiento entre VMs por dueño, los `origenes_vm<N>` con `/32`, los cortes de la VPN,
el `ct state invalid drop`, el corte de egress— es **idéntico en los dos modos**. Es el mismo motor
con otra topología, no dos motores.

Una precaución que se paga cara si falta: los `set` con `flags interval` **rechazan elementos
solapados**, y un set inválido no tumba una regla sino el ruleset *entero* al validar —`nftApply`
deja la tabla vigente intacta y el panel cree que aplicó. Las redes de confianza vuelven eso
alcanzable (alguien escribe `192.168.0.0/16` y ahí adentro caen las `/32` de sus VMs), así que hay
dos defensas: el `PUT` rechaza los solapamientos que puede ver y **nombra cuál es el CIDR**, y el
generador filtra los que queden con `sinSolapamientos()` —para la VM que se crea *después*, cuando
no hay ninguna pantalla mirando.

## Modelo de red vigente

### La regla fundamental: adentro del huésped siempre va la IP privada

**La placa de red del sistema operativo lleva siempre la IP privada** (`172.20.0.x`), tenga la VM
una IP pública o no. La pública **no se le configura nunca al huésped**: vive en el host y es
únicamente un DNAT en el firewall. De esa sola regla salen las tres propiedades que definen el
modelo:

1. **Alta con IP pública** → se le configura la privada al SO y se publica el acceso (RDP/SSH)
   como un DNAT en un **puerto sorteado** sobre la IP pública. El 22 y el 3389 no se exponen nunca
   en su valor real.
2. **La regla pública se borra y se rearma cuando el usuario quiera.** Cerrar el acceso publicado
   es una acción normal, y volver a abrirlo sortea un puerto nuevo — `openPort` detecta que el
   puerto pedido es el de acceso y lo ofusca solo, sin que haya que pedir nada especial.
3. **Alternar pública ↔ privada no toca la red de adentro.** Como el huésped nunca tuvo la pública,
   ponerla o sacarla es agregar o quitar reglas en el host: el acceso por la IP privada —LAN y
   VPN— **sigue intacto** en las dos direcciones del cambio.

> **Por qué está escrito tan grande.** Escribirle la pública al huésped lo deja sin red y de la
> peor manera posible: responde ARP por una dirección que el host rutea a otro bridge, nadie
> contesta por la privada, el DNAT entrega a una IP que no existe — y el panel sigue mostrando
> todo bien. Pasó: ver el commit *«Al huesped se le escribia la IP publica y lo dejaba sin red»*.
> El valor que va adentro es `network.guest_ip`, **nunca** `effective_ip`, que es la de mostrar.

La IP pública se pide con un checkbox al crear la VM y **se cobra aparte**: son 17 IPv4 en total y
no se fabrican más.

Motor de NAT/firewall por VM (`vm_port_forwards`, `internet_egress`) en
`src/services/networkEngine.js`/`nftGenerator.js` — gestiona su propia tabla `inet vpscp`, separada
del firewall del host (`ip filter`/`ip mangle`) que usa este README para el acceso público del panel.

| | Sin IP pública | Con IP pública |
|---|---|---|
| IP en el huésped | privada `172.20.0.x` | **la misma privada** |
| Desde internet | inalcanzable, sin excepción | los puertos publicados, con DNAT 1:1 |
| Puertos | no tiene ni puede tener | qué llega **desde internet** |
| Desde la red interna | las otras VMs del dueño y las VPN que la autoricen | igual |
| Acceso del dueño | consola local, terminal del panel, VPN | + RDP/SSH en el puerto sorteado |
| Costo | solo el plan | plan **+ IP** |

**Una VM sin IP pública no tiene puertos ni puede tenerlos**: ya es alcanzable entera desde sus
orígenes de confianza, así que pedirle además una lista de puertos para su propia red interna sería
una segunda lista que dice lo mismo y que se olvida de actualizar.

### Deshabilitar internet: la pública muere entera, la privada queda solo entrante

El toggle de salida a internet corta **dos cosas distintas**, y la diferencia importa:

| | con internet deshabilitado |
|---|---|
| IP pública | **sin conectividad ninguna**, en los dos sentidos |
| IP privada | **solo entrante**: se la alcanza, pero no inicia nada |

La VM sigue siendo alcanzable desde los orígenes de confianza de su dueño —sus otras máquinas y las
redes VPN que la autoricen— porque es justamente por ahí por donde se entra a arreglarla. Lo que
pierde es la capacidad de **iniciar**: ni a internet, ni a sus vecinas, ni a los peers de la VPN.
Antes la regla llevaba `ip daddr != @internos` y la VM podía seguir abriendo conexiones hacia
adentro; quedó afuera a propósito, porque «solo entrante» no admite excepciones y el caso en que se
apaga el egress es el de una VM en la que ya no se confía.

Tres detalles de implementación que no son opcionales:

- **El corte de la pública se matchea con `ct original ip daddr`**, no con `ip daddr`. La cadena
  `forward` corre después del DNAT, así que cuando el paquete llega el destino ya es la privada —
  el mismo motivo por el que los puertos publicados usan `ct original proto-dst`. Como el tuple
  original define al **flujo** y no al paquete, una sola línea alcanza los dos sentidos.
- **Va antes del `accept` de `established`**; el corte saliente va después y con `ct state new`.
  Si el de la pública fuera después, cualquier conexión ya abierta lo esquivaría; si el saliente
  fuera antes o sin `ct state new`, se llevaría puestas las respuestas de la VM a lo que le entra y
  «conectividad entrante» no significaría nada.
- **Las conexiones ya establecidas se cortan aparte**, con `conntrack -D` (`dropEstablishedEgress`):
  el ruleset solo decide sobre lo nuevo. Se borra todo lo que la VM originó (`-s <ip del huésped>`)
  y todo lo que entró por la pública (`-d <pública>`), y **no** se toca lo que entró por la privada.
  En conntrack los flujos que origina una VM NAT aparecen con su **privada** como origen: el SNAT
  1:1 corre en `postrouting`, después de que la entrada ya quedó creada.

Eso último **no funcionaría solo con reglas de nftables**: dos VMs del mismo bridge con `/24` son
on-link entre sí y su tráfico nunca pasa por el host (`br_netfilter` tampoco está cargado acá). Por
eso cada VM NAT lleva `<port isolated='yes'/>` en su interfaz libvirt **y** prefijo `/32` en el
huésped. Detalle completo y verificación en **`docs/runbook-network.md`**.

**El deny-by-default entrante está activo desde el 2026-08-07.** Toda VM con IP pública dedicada
sólo acepta conexiones nuevas en los puertos que tenga registrados en `vm_port_forwards`; el resto
se descarta. Procedimiento, puertos preservados, verificación y rollback: **`docs/runbook-network.md`**.

Dos consecuencias que conviene tener presentes:

- **La ofuscación de puertos recién ahora es real.** Antes del corte, una VM Windows respondía RDP
  tanto en su puerto ofuscado como en el 3389 directo, porque no había nada que cerrara el segundo.
- **`pterodactyl` quedó cerrada**, por decisión explícita del operador: entró al corte sin ningún
  puerto registrado. Lo que necesite se abre desde el panel.

## Interfaz: el lenguaje visual de Google Cloud

La spec (`/root/vpscp.md`) pide "simular el estilo visual y experiencia de Google Cloud Platform".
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
(`vpscp_nav_collapsed`), igual que el teclado en pantalla guarda su altura.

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

- **La clave es por usuario** (`vpscp_recent_vms:<id>`). `localStorage` es del navegador, no de la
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
administrador podía cambiar un nombre, cargar créditos o suspender una cuenta, y el afectado seguía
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

## Créditos y planes

**Las cuotas de recursos ya no existen** (`user_quotas` se eliminó). Lo que limita a un usuario es
su **saldo**: cada VM consume créditos por hora **mientras existe**, encendida o apagada, porque su
disco y su IP pública siguen ocupados igual. Al caer por debajo del umbral, sus VMs se suspenden
solas y se apagan; al recargar, se reanudan solas.

Con una excepción que vale la pena leer entera, porque es donde esa tesis se rompió: para las
**cuentas de prueba** el saldo acota el gasto pero nunca acotó la cantidad —crear una VM exige un
minuto de crédito— así que llevan cuatro límites propios y sus máquinas además se **borran** al
quedarse sin saldo. Ver «Cuentas de prueba», más abajo.

| Pieza | Dónde |
|---|---|
| Motor de cobro | `backend/src/services/billing.js` |
| Catálogo de planes | tabla `plans`, ABM en `/api/plans` (permiso `plans.manage`) |
| Precios por unidad | tabla `billing_settings`, fila única (`billing.manage`, solo superadmin) |
| Libro mayor | tabla `credit_transactions` — el porqué de cada movimiento de saldo |
| Ciclo periódico | `server.js`, cada `BILLING_CYCLE_INTERVAL_MS` (**1 min** por defecto) |
| Cuentas de prueba | `backend/src/services/trialAccounts.js` — sus cuatro límites y el barrido que borra sus VMs vencidas |

### Cinco decisiones que no son obvias

**La tarifa se congela al crear la VM** (`vms.hourly_rate`). Si se leyera del plan en cada cobro,
cambiar un precio reescribiría retroactivamente lo que paga una VM que ya estaba andando. El precio
nuevo rige solo para las próximas.

**El tiempo transcurrido se calcula en SQL, nunca en Node.** MariaDB devuelve los `TIMESTAMP` como
`Date` etiquetados UTC pero con la hora local adentro, así que `Date.now() - billed_until` da **3
horas de más** en este host (UTC-3). Sobre una tarifa horaria, eso es cobrar de más en cada ciclo.
Por eso el motor usa `TIMESTAMPDIFF`. Verificado: dos horas simuladas cobran `2.0000 h`, no 5.

**`billed_until` se adelanta por los segundos cobrados, no a `NOW()`.** Entre el `SELECT` y el
`UPDATE` pasa tiempo real; saltar a `NOW()` regalaría esa fracción en cada ciclo. Como consecuencia,
el ciclo es idempotente respecto del tiempo: correrlo más seguido o más espaciado da el mismo total.

**Una VM suspendida no acumula cargos.** Si siguiera cobrando, un usuario sin saldo vería crecer una
deuda que no puede frenar — sus VMs ya están apagadas por el sistema.

**El Super Administrador está exento de la suspensión automática.** Sus VMs son la infraestructura
de la casa (en este host, el servidor de correo y el panel de juegos): un saldo mal cargado no puede
ser motivo para que el sistema apague la producción solo. Se le cobra igual y su saldo puede quedar
en rojo; lo que no ocurre es el apagado automático.

### VMs sin cargo

`vms.billing_exempt` marca una VM como **infraestructura propia**: no consume créditos, no se
suspende por saldo y **la exención sobrevive a los cambios de tamaño**. Se activa al crearla, desde
«Mostrar opciones avanzadas», y requiere `plans.manage` — decidir cuánto vale algo y decidir que no
vale nada son la misma atribución.

Las cuatro VMs que ya existían quedaron marcadas así. Antes tenían simplemente `hourly_rate = 0`,
que funcionaba pero no dejaba constancia de que fuera una decisión: un resize se lo pisaba sin
avisar y no había cómo distinguirlo de un error de carga.

Un detalle que no se ve: el ciclo de cobro **adelanta el `billed_until` de las VMs exentas** aunque
no les cobre. Sin eso, el día que a una se le saque la exención se le facturaría de golpe todo el
tiempo que estuvo exenta — meses, en el caso de la infraestructura de la casa.

### Se cobra por minuto, y el libro mayor se agrega por día

El cobro **siempre fue prorrateado al segundo**: `settleVm` calcula
`TIMESTAMPDIFF(SECOND, billed_until, NOW())` y cobra la fracción exacta, así que una VM que vivió 7
minutos paga 7 minutos. «Por hora» es la unidad en la que está escrita la tarifa, no el tamaño del
bloque. Lo que cambió es la **cadencia**: el ciclo pasó de 5 minutos a 1, así que el saldo se mueve
cada minuto y una suspensión por falta de crédito llega dentro del minuto.

Eso solo es sostenible porque los cargos de una VM **se acumulan en una sola fila de
`credit_transactions` por día** (`billing.record` con `aggregateDaily`, un upsert sobre
`unique(user_id, vm_id, kind, period_date)`). Con una fila por ciclo serían 1440 por VM por día y la
pantalla de Movimientos dejaría de servir para lo único que sirve. Las recargas y los ajustes van
con `period_date = NULL` y nunca se agregan: cada uno es un evento con su motivo.

Dos consecuencias que no son obvias:

- **`balance_after` de una fila agregada es el saldo tras su último cargo**, no tras el primero. Por
  eso el libro se ordena por `COALESCE(updated_at, created_at)` y no por `id`: si no, la fila del
  día quedaría clavada en la posición de su creación mostrando un saldo posterior al de las filas
  que tiene encima.
- **`users.credits` tuvo que pasar a 6 decimales.** Con 4, un cobro de un minuto del plan más
  barato (0.000114) se redondeaba a 0.0001 —un 12% de error— y la suma del libro dejaba de cuadrar
  con el saldo. Igualada la escala con `credit_transactions.amount`, el invariante «suma del libro =
  saldo» vuelve a valer, que es lo único que permite auditarlo.
- **El importe se redondea en Node, no en la base.** El saldo y el libro son dos acumuladores
  decimales independientes: pasándoles el float crudo, MariaDB lo redondea por separado en cada lado
  y derivan un ULP cada tanto — a 525.000 cobros por año, eso se nota. `billing.record` redondea a
  6 decimales **una vez** y manda el mismo número a los dos. Verificado: 6 ciclos seguidos con
  diferencia exacta de 0.

### La unidad mínima para crear es un ciclo, y antes era una hora

`billing.assertCanAfford` es la puerta de entrada al alta, al resize, a la transferencia y a la red
VPN. Comparaba el saldo contra la **tarifa horaria pelada**, así que de hecho exigía **una hora**
de crédito para poder crear algo — sesenta veces lo que su propia justificación pedía («no crear
algo que el próximo ciclo apaga»), porque ese próximo ciclo llega dentro de un minuto. El síntoma
era el que se ve desde afuera: no se podía crear una VM para usarla un minuto, aunque el motor de
cobro supiera facturar un minuto perfectamente.

Ahora pide **un ciclo**, y el número sale de `config.billing.cycleIntervalMs` en vez de un `1/60`
escrito a mano. No es purismo: son dos cifras que tienen que moverse juntas o el gate deja de
significar lo que dice. La contrapartida hay que tenerla presente —
**`BILLING_CYCLE_INTERVAL_MS` dejó de ser un knob puramente de cadencia**: espaciar el ciclo a 5
minutos por performance encarece la entrada 5×, y bajarlo a 10 s deja crear con diez segundos de
saldo. Queda anotado en `config/index.js` y en `.env.example`, que es donde alguien lo va a tocar.

El asistente de alta calcula el mismo «te alcanza» del lado del navegador, así que el resumen de
facturación expone `min_hours_to_create`: es un dato de configuración del servidor y el frontend no
tiene cómo conocerlo solo. El mensaje del 402 dejó de nombrar el período por el mismo motivo —
`{necesario}` ya trae la cifra exacta y no puede quedar viejo.

### Se factura desde que la VM se crea, y no puede ser de otra manera

`billed_until` se pone en el `INSERT`. Se cobra el aprovisionamiento —el clonado del qcow2, el seed
ISO, la inyección de la credencial de Windows— y se cobra el arranque del huésped. Si a alguien se
le termina el saldo justo cuando la VM terminó de instalarse, se suspende.

Eso no siempre fue así, y el desvío duró un día. Al bajar la unidad mínima al minuto apareció la
pregunta razonable de si convenía no cobrar el rato en que la VM todavía no se puede usar, y se
probaron las dos formas: `billed_until` en `NULL` durante el aprovisionamiento, y después en el
futuro (`NOW() + INTERVAL n MINUTE`, 1 minuto en Linux y 9 en Windows) para tampoco cobrar el
arranque. Las dos se revirtieron.

**El motivo es que cualquier ventana sin cargo al crear se cobra sola.** `deleteVm` cierra la cuenta
con `settleVm`, que con un `billed_until` futuro obtiene un `TIMESTAMPDIFF` negativo y sale sin
cobrar: crear una VM, usarla ocho minutos y borrarla salía **cero**, y el truco se repite sin
límite.

Y **no hay reconciliación que lo arregle**, que es la parte que no es obvia. La reparación que uno
propone —«si borrás durante el perdón, te lo cobro»— no cierra nada: basta esperar a que el perdón
venza y borrar un segundo después para caer en el camino normal, donde el cobro arranca recién al
final del perdón y los nueve minutos se regalaron igual. N minutos gratis por VM creada regalan N
minutos por VM creada; es inherente al esquema, no un defecto de implementación. Las únicas salidas
reales son no dar la ventana, o cobrar un cargo de alta que la cubra —que es lo mismo, con más
maquinaria—.

La aritmética termina de cerrarlo. El perdón protegía entre 0,001027 y 0,008219 créditos por VM
—entre **$1,70 y $13,56**— y a cambio abría cómputo gratis ilimitado. El daño peor ni siquiera era
la plata: cada vuelta del truco le cuesta al host un clonado de qcow2, un seed ISO, libguestfs y
reglas de nftables. Se estaba defendiendo un peso con la puerta abierta.

**La consecuencia se acepta a ojos abiertos:** una VM con el saldo al límite puede suspenderse
mientras todavía se está creando, y el usuario paga un arranque al que nunca llegó a entrar. Es
preferible a estar en pérdida, y es además lo que hace cualquier proveedor: nadie regala el
arranque.

### La IP pública se cobra aparte, y el plan puede fijar su precio

`price_per_public_ip_hour` **se suma al plan**, no lo reemplaza. El plan pone el cómputo; la IPv4
dedicada es un recurso escaso e independiente, y una VM en NAT compartida no la usa.

El global está en **8 por mes** — por encima del plan más barato a propósito, para que pedirla sea
una decisión y no un «por las dudas», ahora que el modo por defecto es NAT. Un plan puede pisarlo
con su propia columna `plans.price_per_public_ip_hour`.

Esa columna es **NULLABLE y `NULL` no es lo mismo que 0**: NULL es «este plan no opina, seguí al
global» —y acompaña cualquier cambio futuro del precio base—, mientras que 0 es «en esta familia la
IP va incluida». Con un `NOT NULL DEFAULT 0` las dos se leerían igual y subir el global no
alcanzaría a ningún plan. Las VMs a medida no tienen plan del que heredar y usan siempre el global;
por eso un resize —que las convierte en a medida— las devuelve al precio global.

> Esto arregla un defecto real: `rateFor` hacía `if (plan) return plan.price_per_hour` y salía
> antes de sumar la IP, así que **todas las VMs con plan tenían su IP pública gratis**.

### Planes y VMs a medida

Al crear una VM se elige **un plan del catálogo**, y los recursos salen de él — el pedido no los
manda, para que no se pueda pedir un plan barato con recursos de uno caro. Quien tiene
`plans.manage` puede además armar una VM **a medida**, cuyo precio se arma con los precios por
unidad (vCPU, GB de RAM, GB de disco, IP pública).

Redimensionar una VM la convierte en "a medida" y recalcula su tarifa: una vez que sus recursos no
coinciden con los del plan, seguir mostrándola como ese plan sería mentir sobre lo que paga. Antes
de cambiar la tarifa se cobra lo devengado con la vieja, y lo mismo al transferirla a otro dueño o
al borrarla — si no, las últimas horas de cada VM saldrían gratis.

### El saldo solo cambia por un camino

`users.credits` es el saldo y `credit_transactions` es su explicación. **Ninguna ruta escribe esa
columna directamente**: todo pasa por `billing.record()`, que deja la fila correspondiente. Por eso
`PATCH /api/users/:id` ya **no** acepta `credits`. Si alguna vez el saldo no cuadra con la suma del
libro mayor, es que alguien se salteó el servicio.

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

Lo que **se conserva**: el nombre, el UUID, la MAC, la IP privada, la IP pública, los puertos
publicados, las autorizaciones de VPN, el plan, la tarifa y el ciclo de cobro. Lo que **se pierde**:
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
*fusiona*: dejar el `50-cloud-init.yaml` y agregar un `99-vpscp.yaml` con otra IP deja la interfaz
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

## Rango de puertos públicos

En esta infraestructura **no llega tráfico por encima del puerto 35565**. Tanto los puertos que
abre el usuario como el rango ofuscado de SSH/RDP tienen que quedar por debajo:

```ini
PUBLIC_PORT_MIN=1
PUBLIC_PORT_MAX=35565
OBFUSCATED_PORT_MIN=30000
OBFUSCATED_PORT_MAX=35565
```

El backend rechaza con `400` cualquier `public_port` por encima del techo: aceptarlo sería publicar
un puerto que nunca va a recibir una conexión.

**El piso, en cambio, es 1 y no 1024.** Reservar los puertos privilegiados tiene sentido cuando
todos los inquilinos comparten una IP, y acá no la comparten: cada VM publica sobre **su propia** IP
del pool y el DNAT está acotado por `ip daddr`, así que dos VMs pueden tener el 80 abierto sin
pisarse. La única IP que sí compartiría puerto con el host es `38.180.185.97` —donde escucha
nginx—, y por eso figura `reserved` en `ip_pool` y el asignador nunca la entrega. Con el piso en
1024 no se podía publicar un sitio web, que es el caso más común de todos.

**En modo laboratorio los dos párrafos de arriba cambian de signo**, y por el mismo razonamiento
leído al revés. El techo de 35565 lo imponía *esa* red y ahí no existe: son los 65535 completos
(`network_settings.public_port_max`). Y las VMs **sí** comparten dirección —la del host en la LAN—,
así que vuelve a valer lo que acá no valía: el puerto público es **único en todo el panel**, y los
puertos del propio host (22, 80, 443, el de la API, el UDP de la VPN, más `reserved_host_ports`) no
se entregan. `openPort` hace los dos chequeos, que es donde hay alguien mirando que pueda elegir
otro número; el generador emitiría las dos reglas y ganaría la primera, en silencio.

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

## La consola del panel

Dos vías, las dos **out-of-band**: funcionan aunque la red del huésped esté rota, porque no pasan por
ella. En pantalla se llaman **«Consola local»** —la gráfica— y **«Terminal del panel»** —la de texto,
que es la consola serie de libvirt y no un cliente SSH, aunque cuando la VM tiene una vía externa la
etiqueta pase a decir SSH.

La gráfica va sobre **SPICE**. El navegador no habla SPICE ni TCP, así que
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
(`vpscp_kbd_kh`) y, mientras haya una manual, deja de seguir al ancho de la ventana.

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

## Toggle de salida a internet

`PATCH /api/vms/:id/egress` escribe `vms.internet_egress` y regenera la tabla `inet vpscp`. Con
el egress deshabilitado, el generador emite:

```
ip saddr <ip-vm> ct state new counter drop comment "vm:<id> egress-disabled"
```

El alcance del corte **depende de si la VM tiene IP pública**:

| | Regla | Conntrack |
|---|---|---|
| **Con IP pública** dedicada | **saliente y entrante**, **antes** del `established accept` | `-s` y `-d` |
| **Sin IP pública** (NAT compartida) | sólo `ct state new` saliente, después del `established accept` | sólo `-s` |

Una VM con IP pública está expuesta directamente a internet, así que cortarle la salida la aísla
del todo. Una en NAT compartida no recibe tráfico entrante dirigido —comparte la IP de salida con
las demás—, así que sólo hay salida que cortar.

Dos detalles que importan:

- **La regla del caso NAT sólo matchea `ct state new`.** Por sí sola no corta lo que ya está
  abierto: una descarga en curso o una sesión SSH seguían funcionando después de apagar el toggle,
  y parecía que no hacía nada. Por eso `setEgress` ejecuta además `conntrack -D`.
- **Las reglas del caso con IP pública van ANTES del `established accept`.** Si fueran después,
  las conexiones ya abiertas lo esquivarían y el bloqueo no se notaría.
- **La regla lleva `counter`.** Es la única forma de comprobar desde el host que el bloqueo está
  actuando; sin él, un toggle que funciona y uno que no se ven idénticos:

```bash
nft list chain inet vpscp forward     # el contador de la regla debe crecer
```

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
arranque). El motor de red del panel solo administra la tabla `inet vpscp` y **nunca** escribe en
`ip filter`/`ip mangle`.

## VPN de acceso: redes cerradas hacia las VMs

Una VM en NAT compartida no es alcanzable desde internet — por diseño, no se emite ni un DNAT hacia
una IP privada. La VPN es el camino que la hace alcanzable **para quien el dueño decida**, sin abrir
un solo puerto.

El dueño crea una red, **elige a qué máquinas llega** y carga el nombre de cada integrante; el panel
hace el resto: sortea el par de claves, le asigna una dirección, lo carga en el kernel y devuelve el
`.conf` y el QR. Un integrante **no es una cuenta del panel**: es una etiqueta con sus credenciales,
no inicia sesión en ningún lado.

**La unidad de permiso es la red, no el integrante.** Se autoriza una vez y todos sus integrantes
heredan ese alcance; con 14 integrantes por red, la alternativa serían 14 listas para decir lo
mismo. Es lo que hace que dos redes de un mismo usuario signifiquen cosas distintas — «Contadores»
llega a la VM de facturación y «Desarrollo» a las otras dos — en vez de ser dos formas de agrupar a
la misma gente.

| | |
|---|---|
| Interfaz | Una sola, `wg2`, compartida por todas las redes |
| Puerto | UDP 29000 sobre `38.180.185.97` |
| Pool | `10.9.0.0/16`, repartido en `/28` (14 integrantes por red) |
| Alcance de un integrante | Las máquinas que **su red** tiene elegidas (NAT o con IP dedicada, siempre del dueño) |
| Entre integrantes | No se ven, ni siquiera dentro de la misma red |
| Salida a internet | No: túnel partido |

**Una sola interfaz y no una por red.** El kernel maneja miles de peers por interfaz sin costo
apreciable, y el *cryptokey routing* ya impide que un peer use la dirección de otro. Lo caro acá no
es el kernel: es **publicar un puerto UDP**, que en este host es una regla manual en `ip filter` —
la cadena que el panel deliberadamente no administra. Una interfaz por red convertiría cada alta en
una intervención a mano. `vpn_networks.interface` queda como columna para poder separar una red más
adelante sin migrar nada.

**El aislamiento lo hace nftables, no WireGuard.** El kernel impide que un peer *use* la dirección
de otro; que no la *alcance* es cosa del ruleset. `@internos` no alcanzaba: sirve para dos preguntas
distintas —"¿esto es un destino interno?" y "¿este origen puede llegar?"— y el CIDR de la VPN
**tiene** que ser lo primero (sin eso la respuesta de una VM a un peer se va por `wg0` y se pierde)
pero **no puede** ser lo segundo para todos. Por eso hay tres tipos de set: `internos` (destinos),
`origenes_base` (orígenes para una VM que ninguna red autoriza) y `origenes_vm<N>` (orígenes para la
VM N: las subredes NAT más las de las redes VPN que la tienen elegida).

> El set es por **VM** y no por dueño, que fue el primer intento. Por dueño, todas las VMs de un
> usuario compartían el mismo set: sus dos redes VPN daban exactamente el mismo acceso y separarlas
> era decorativo. Por VM, «esta red llega a estas dos máquinas» se puede expresar.

> El alcance entre VMs NAT no cambió: siguen alcanzándose todas entre sí sin mirar el dueño. Acotar
> eso es otra discusión.

**Quién valida qué.** La ruta comprueba que cada máquina elegida sea del dueño **de la red** (no de
quien opera, porque un administrador edita redes ajenas). Esa validación es lo único que sostiene el
aislamiento en esa capa: el firewall traduce la tabla a reglas, no la audita. Y transferir una VM a
otro usuario **suelta** sus autorizaciones — dejarlas le regalaría al dueño anterior un acceso
permanente por un camino que no pasa por el panel.

**El `AllowedIPs` del cliente es la lista exacta de esas máquinas**, una `/32` por cada una. Por eso
cambiar el alcance de una red obliga a volver a bajar el `.conf`; el archivo se regenera a pedido,
así que basta con descargarlo de nuevo.

**Quitar el acceso corta las sesiones en curso.** Rehacer el ruleset no alcanza: la regla que
autoriza a una subred VPN contra una VM decide sobre conexiones **nuevas**, y lo que ya estaba
abierto lo sigue dejando pasar `ct state established,related accept`. Sin cortar conntrack, sacarle
una máquina a una red dejaba el RDP en curso funcionando hasta que el integrante se desconectaba —
o sea que la revocación "parecía no aplicarse". Por eso `PATCH /vpn/networks/:id` y el borrado de
una red llaman a `networkEngine.cortarAccesoVpn()`, que hace `conntrack -D -s <subred> -d <ip-vm>`
por cada máquina revocada.

Los dos cortes **totales** de la VPN (los integrantes no se ven entre sí, y no hay salida a internet
por el túnel) no necesitan esto: se emiten *antes* del accept de `established`, porque son reglas de
`drop` explícitas. El acceso por máquina no puede resolverse así — es la **ausencia** de una regla de
`accept`, y una ausencia no tiene dónde adelantarse.

**MTU 1340, en los dos extremos.** `wg2` viaja adentro de `wg0`: `1400` (MTU real del camino) menos
`60` de encabezado WireGuard sobre IPv4. Va en `wg2.conf` y en el `.conf` de cada cliente. Con un
valor mayor reaparece el agujero negro de la sección de MTU de más arriba, pero del lado del
cliente: anda desde algunas redes y desde otras se cuelga. Se comprueba con `ping -M do -s 1312`
(pasa) y `-s 1313` (falla).

**Las claves privadas se guardan cifradas.** Es la excepción a la costumbre del panel de no
persistir credenciales recuperables, y tiene motivo: el requisito es que el dueño pueda volver a
bajar el `.conf` cuando se pierda un dispositivo, sin dar de baja al integrante. Se cifran con
AES-256-GCM y `VPN_KEY_SECRET` del `.env` (`services/secretBox.js`). GCM y no CBC porque es
autenticado: una fila alterada **falla** en vez de devolver bytes basura que terminarían en un
`.conf` que no conecta y no dice por qué.

**Los peers no viven en `wg2.conf`.** Viven en la base, y `wgEngine.syncAllPeers()` los repone al
arrancar y en cada reconcile, en las dos direcciones: agrega los que faltan y **quita los que
sobran**. Reconciliar en un solo sentido es la trampa clásica — un peer borrado mientras el proceso
estaba caído se quedaría en el kernel para siempre. Esa misma consulta filtra por
`users.status = 'active'`, que es lo que hace que suspender una cuenta le corte el túnel: es el
tercer camino hacia una VM después de la API y la consola, y el único que sigue funcionando aunque
se revoquen todos los tokens.

### Puesta en marcha en el host

```bash
wg genkey                       # va en /etc/wireguard/wg2.conf
wg-quick up wg2 && systemctl enable wg-quick@wg2
# El puerto UDP, en la POSICIÓN 2 de INPUT:
iptables -I INPUT 2 -d 38.180.185.97/32 -p udp --dport 29000 -j ACCEPT
# Y el orden de arranque, que ese `enable` por sí solo deja mal (ver abajo):
mkdir -p /etc/systemd/system/wg-quick@wg2.service.d
cp deploy/network/wg-quick@wg2.service.d-orden.conf \
   /etc/systemd/system/wg-quick@wg2.service.d/orden.conf
systemctl daemon-reload
```

> **La posición 2 no es un detalle.** La regla 1 de `INPUT` es `-i wanip -j DROP`, puesta a
> propósito para que las VMs no alcancen el host por la puerta de enlace. Insertar el `ACCEPT` en la
> posición 1 la saltearía y les abriría el puerto de la VPN justamente a las VMs.

`wg2.conf` además lleva `PostUp = ip route replace 10.9.0.0/16 dev wg2 table 100`. Sin eso, una VM
con **IP dedicada** que responde a un peer se pierde: `mangle PREROUTING -i wanip` marca *todo* lo
que entra por `wanip`, `fwmark 0x1` lo manda a la tabla 100 y ahí el único route es
`default dev wg0`. Se corrige desde la tabla 100 y no desde `mangle`, para no tocar `ip mangle`.

### `FwMark = 0x2`: sin esto no cierra un solo handshake

`wg2.conf` lleva además una marca propia y su tabla de ruteo:

```ini
FwMark = 0x2
PostUp = ip rule list | grep -q 'fwmark 0x2 lookup 101' || ip rule add fwmark 0x2 lookup 101
PostUp = ip route replace default dev wg0 table 101 src 38.180.185.97 mtu 1400 advmss 1360
```

**El síntoma engaña.** El paquete del cliente *entra* —`wg show wg2` cuenta el tráfico y muestra el
peer con su endpoint real—, pero `latest handshake` queda en `0` y el cliente informa **«0 B
recibido»** y «Nunca se conectó». Parece un problema de firewall o de MTU, y no es ninguno de los
dos: la respuesta sale con origen `192.168.15.2` por `enp1s0f0`, en vez de `38.180.185.97` por
`wg0`. El cliente le habló a la IP pública y le contesta otra —privada, encima—, así que la
descarta.

La causa es un círculo entre dos mecanismos que por separado están bien. El reruteo por el túnel lo
dispara `mangle OUTPUT -s 38.180.185.97 -j MARK --set-xmark 0x1`, que matchea **por origen**; pero
`wg2` elige el origen **antes**, con la tabla `main`, cuyo default es `via 192.168.15.1 dev
enp1s0f0`. Como `38.180.185.97` vive en `wanip` y no en `enp1s0f0`, el kernel nunca la elige solo, y
sin ese origen la regla no matchea nunca.

**La marca sola no alcanza**: manda el paquete por `wg0`, pero el origen pasa a ser `10.0.0.2`, la IP
interna del túnel. Hacen falta las dos mitades — la marca *y* el `src` de la ruta. Se puede
comprobar sin conectar a nadie:

```bash
ip route get <ip-del-cliente> mark 0x2      # debe decir: dev wg0 table 101 src 38.180.185.97
```

Marca y tabla **propias** (`0x2` / `101`) a propósito: la tabla 100 sostiene la IP pública del panel
y la salida a internet de todas las VMs, y no hay motivo para tocarla por esto. El `ip rule add` va
guardado con un `grep -q` porque **no es idempotente**: sin la guarda, cada `wg-quick up wg2` suma
una regla duplicada y nadie se entera.

### El `enable` por sí solo la deja rota: wg2 tiene que arrancar **después** de wg0

`systemctl enable wg-quick@wg2` es la mitad del trabajo, y la que falta no se nota hasta el
siguiente reinicio del host. La plantilla `/usr/lib/systemd/system/wg-quick@.service` solo declara
`After=network-online.target`, así que systemd arranca **todas** las instancias en paralelo. Y `wg2`
no puede: su `PostUp` pide `src 38.180.185.97`, una dirección que no pone ifupdown sino el propio
`wg0`, con su `PostUp = ip addr add 38.180.185.97/32 dev wanip`.

Es una carrera, y `wg2` la pierde por milisegundos:

```
10:09:09 Starting wg-quick@wg0.service ...
10:09:09 Starting wg-quick@wg2.service ...
10:09:09 wg-quick[1479]: Error: Invalid prefsrc address.
10:09:09 Finished wg-quick@wg0.service.          ← llegó tarde por un pelo
10:09:09 Failed to start wg-quick@wg2.service.
```

El final es peor que un error suelto: `wg-quick` **borra la interfaz que acababa de crear**, así que
después del arranque no queda ni `wg2` ni rastro visible del problema en el panel. El backend lo
dice una vez —`[vpn] sin reponer peers al arrancar: la interfaz wg2 no existe en el host`— y después
solo repite un `[vpn] reconcile omitido` cada 15 minutos. Nadie mira eso: el síntoma que se ve es
que la VPN dejó de funcionar «desde que se reinició el server».

La cadena real de dependencias es `wanip` → `wg0` (direcciones, rutas /32 y todo el `iptables`) →
`wg2` → `vpscp-backend` (que repone los peers). Se le enseña a systemd con un drop-in:

```ini
# /etc/systemd/system/wg-quick@wg2.service.d/orden.conf  (plantilla en deploy/network/)
[Unit]
After=wg-quick@wg0.service
Requires=wg-quick@wg0.service
```

`Requires` además del `After`: sin `wg0` esta interfaz no tiene ruteo posible, y es mejor que falle
temprano y con el motivo correcto que quedar levantada y muda. Ordenar contra `networking.service`
**no** alcanza — `wanip` ya está arriba cuando `wg2` corre; lo que falta es la dirección que le pone
`wg0`. Y el drop-in va en `/etc/systemd/system/`, no editando la plantilla de `wireguard-tools`, que
se pisa en cada `apt upgrade`.

## Redes internas (VPC): dos VMs tuyas no se ven por serlo

Hasta el 2026-08-13, el firewall armaba el set de orígenes de confianza de cada VM con las `/32` de
**todas** las máquinas de su dueño. O sea: dos VMs del mismo cliente se alcanzaban en todos los
puertos, automáticamente, sin que nadie lo pidiera. Ser del mismo dueño no es un motivo para que una
base de datos acepte conexiones de un servidor web — lo único que tenían en común era haber nacido
en la misma cuenta.

Desde entonces el acceso entre máquinas propias es **explícito**: una VM nace aislada y solo alcanza
a las que su dueño haya puesto con ella en una **red interna**. Las de distinto dueño no se veían
antes y siguen sin verse.

### Por qué no hace falta ni una VLAN ni un bridge nuevo

Cada VM NAT recibe su privada **con prefijo `/32`** y gateway on-link, y su interfaz libvirt lleva
`<port isolated='yes'/>`. Consecuencia: **ningún paquete VM↔VM se conmuta en L2** — todos suben al
host, que es el gateway, y pasan por el hook `forward` de `inet vpscp`. El port-isolation solo
prohíbe puerto-aislado ↔ puerto-aislado; el puerto local del bridge no es aislado, así que host→VM
sigue andando.

O sea que una red interna es **una decisión de nftables y nada más**. No hay que tocar el huésped,
ni cloud-init, ni el XML de libvirt, ni agregar placas. Es lo que la hace barata y lo que la hace
gratis: no agrupa ningún recurso escaso, así que no hay tarifa, ni bloque que reservar, ni
`billing_exempt` que mienta.

Las dos mitades que sostienen todo esto no están en el generador de reglas. Sin `/32` en el huésped,
dos VMs de la misma subred son on-link y el switch las conecta sin pasar por ningún hook; sin
`<port isolated='yes'/>`, tampoco. `networkEngine.auditIsolation()` lo vigila al arrancar y avisa por
consola: **si ese aviso aparece, las redes internas dejan de aplicarse** y todas las VMs se ven entre
sí, con exactamente el mismo aspecto desde afuera.

### El modelo

| Tabla | Qué guarda |
|---|---|
| `vpc_networks` | `owner_user_id`, `name`, `enabled`. **Sin `subnet_cidr` ni `interface`**: no es una red, es un conjunto de membresía |
| `vpc_network_vms` | N:M red ↔ VM, las dos FK con `ON DELETE CASCADE` |

`services/vpcMembership.js` traduce eso a `{ [redId]: [vmId…] }` con cuatro condiciones: la red
`enabled`, el dueño `active`, el **owner match** (red de contención ante una transferencia con la
membresía sin limpiar) y `private_ip NOT NULL`. El generador empareja y vuelve a comprobar el dueño
por su cuenta: es la última línea donde una fila corrupta todavía se puede impedir que abra la VM de
un cliente a la de otro.

Vive en su propio archivo, sin dependencias, porque `networkEngine` lo necesita para cargar el
estado y `vpcNetworks` requiere a `networkEngine` para reconciliar: tenerlo en cualquiera de los dos
sería un ciclo de `require`, que en Node no explota — devuelve un `exports` a medio poblar y el
síntoma aparece lejos.

### Cortar lo que ya estaba abierto

Sacar una VM de una red le quita la `/32` del set, pero eso solo decide sobre conexiones **nuevas**:
un SSH en curso sobrevive por `ct state established,related accept`. `cortarAccesoInterno` lo
resuelve, y a diferencia de su gemela de la VPN corta **en los dos sentidos** — allá el origen es
siempre la subred del túnel, acá cualquiera de las dos máquinas pudo haber iniciado la conexión viva
y conntrack indexa por el tuple original.

Lo que **no** corta: los pares que otra red interna del mismo dueño sigue uniendo. Separar dos
máquinas en una red no debe tirar la sesión que otra red suya sigue autorizando.

### Borrado

Los mismos tres caminos que una red VPN, porque el criterio es el mismo: la ruta `DELETE`, el barrido
de VMs de prueba (`server.js`, cuando a un trial se le borra la última máquina) y
`scripts/limpiar-redes-vpn-huerfanas.js`. El predicado de huérfanas lleva **dos** condiciones y no
tres: la tercera de la VPN (`billing_exempt = false`) no tiene equivalente porque acá no hay plata de
por medio.

Además, sin código de por medio: borrar una VM saca sus membresías por CASCADE, borrar un usuario se
lleva sus redes, y `transferVm` borra las membresías dentro de la misma transacción — las redes que
la tenían son del dueño viejo.

### La migración no fue retroactiva

`20260813000005_redes_internas.js` le crea a cada dueño con dos o más VMs privadas una red «Red
interna» con todas ellas, o sea con exactamente el alcance que ya tenían. Que la regla nueva sea la
correcta no autoriza a aplicarla hacia atrás: cambiarle el alcance por debajo a algo que alguien ya
usa es cortarle el acceso sin aviso, y sin un solo error en ningún log que lo relacione. Lo que
cambia es el **default** de ahí en adelante. En este host fue un no-op: cero VMs en `vmlan`.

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
corte de consolas y los dos reconciliadores de VPN.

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
fondo. Lee el color ya resuelto (`vpscp_theme_bg`) para no tener que conocer el catálogo, y si no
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

## Presupuestos

El panel sabía decir cuánto cuesta lo que ya existe y lo que se está por crear en ese instante,
pero no había forma de **planificar un gasto** —tres máquinas y dos redes, por seis meses— ni de que
el cliente se llevara el número por escrito. Eso es `/presupuestos`.

| Pieza | Dónde |
|---|---|
| Registro de cosas cotizables | `backend/src/services/cotizables.js` |
| Motor de cálculo | `backend/src/services/quoting.js` |
| API | `/api/quotes` (`quotes.read.own` · `quotes.create` · `quotes.manage.own` · los `.all` para el equipo) |
| PDF | `backend/src/services/quotePdf.js` (pdfkit, fuentes en `backend/assets/fonts`) |
| Tablas | `quotes` · `quote_items` · `quote_item_links` |
| Pantallas | `frontend/src/features/quotes/` |

### Un presupuesto es un documento, no una consulta

De ahí sale casi todo lo demás. Si se recalculara contra los precios de hoy cada vez que se abre, el
PDF que el cliente recibió ayer y la pantalla de hoy dirían números distintos **sin que nadie hubiera
tocado nada**. Por eso `quotes.pricing_snapshot` congela la fila de `billing_settings` usada y cada
`quote_items.unit_hourly_rate` congela su tarifa — la misma regla de la tarifa congelada que ya rige
en `vms.hourly_rate` y `vpn_networks.hourly_rate`.

La consecuencia práctica: **los ítems de un presupuesto guardado no se editan**. `PATCH` sólo toca
título y notas. Para cambiar la canasta se duplica, lo que deja los dos documentos y hace visible qué
cambió; y como duplicar es re-postear el `payload` que la API ya devuelve, no hace falta un endpoint
propio para eso.

### La tarifa no se recalcula a mano, nunca

`cotizables.vm.tarifa()` llama a `billing.rateFor` y `cotizables.vpn_network.tarifa()` a
`billing.vpnNetworkRate`: las mismas funciones con las que el panel cobra de verdad. Un presupuesto
que no coincide con la factura es peor que no tener presupuesto, y la única forma de garantizar que
coincidan es no tener una segunda fórmula. Verificado plan por plan, con y sin IP pública: **las ocho
combinaciones coinciden al sexto decimal**.

Del lado del frontend había ya una copia a mano de `rateFor` adentro del asistente de alta; se mudó a
`frontend/src/shared/tarifas.ts` en vez de escribir una tercera.

### Lo que está pensado para lo que venga

El pedido puso el énfasis en las implementaciones futuras, y eso se juega en dos decisiones de
esquema: **`quote_items.kind` es `varchar` y no un `enum`**, y **`config` es JSON y no columnas**. Con
un enum, sumar «backup» o «disco extra» sería una migración coordinada con un deploy; con columnas,
cada concepto nuevo obligaría a que todos los ítems cargaran campos nulos que no les corresponden.

Agregar un concepto son **dos entradas y ningún otro archivo**: una en `services/cotizables.js` (su
esquema zod, sus permisos, su tarifa, su rótulo y sus reglas de coherencia) y otra en
`features/quotes/cotizables.tsx` (su formulario, que es lo único que no puede ser genérico). No se
toca la migración, ni el motor, ni la ruta, ni el informe, ni el PDF. Y si alguien registra uno en el
backend y todavía no le escribió el formulario, `GET /quotes/catalog` lo devuelve igual y la pantalla
lo muestra deshabilitado en vez de romperse.

`quote_item_links` es genérica por lo mismo (`source`/`target`/`relation`, no `vpn_item_id`/`vm_id`):
mañana un backup enlazado a una máquina usa esa misma tabla. Y es una tabla y no una lista de `ref`
adentro del `config` porque con FK en CASCADE borrar un ítem no puede dejar un enlace colgado — el
PDF diciendo «alcanza a web-1» con web-1 fuera del presupuesto es el bug silencioso que se paga meses
después.

### Cuatro reglas que no son obvias

**Una máquina con IP privada obliga a elegir una red VPN.** Es el espejo exacto de la regla que el
panel ya aplica al revés (`vpnEligibility`: una red necesita al menos una máquina privada a la que
llegar), y tiene el mismo fundamento: una VM en NAT compartida no es alcanzable desde internet, así
que sin VPN se estaría presupuestando una máquina a la que nadie va a poder entrar. El simulador
ofrece crear la red y enlazarla en un solo clic desde la propia máquina.

**La red VPN se cobra por RED, no por máquina alcanzada.** La implementación ingenua la cobraría una
vez por cada VM enlazada e inflaría el presupuesto. Lo que reserva un bloque del rango finito y
escribe peers en el kernel es la red; el integrante es un archivo `.conf` y la máquina alcanzada no
agrega costo. Hay un test que falla si alguien lo invierte.

**Los créditos a cargar descuentan el saldo *usable*, no el saldo.** `max(0, total − (saldo −
suspend_below))`: por debajo del umbral el panel suspende, así que ese colchón no es plata
disponible, y `total − saldo` prometería un período que se corta antes de terminar. Es la misma
noción con la que `billing.getSummary` calcula el `runway`. Aparte, y como nota, va el número honesto
que además cuenta lo que el usuario ya está gastando hoy: no puede entrar en el total —sería cobrarle
dos veces lo mismo— pero omitirlo hace que la cifra mienta por lo bajo.

**El precio en los otros períodos sí vale la pena, pero como una tira de equivalencias.** La misma
canasta por minuto, hora, día, mes y año: responde «¿y si lo dejo un año?» sin rehacer la cotización,
cuesta cinco multiplicaciones y no compite visualmente con el total, que es el número que el cliente
se lleva. `HORAS_POR_UNIDAD` vive en `utils/schemas.js` al lado de `HORAS_MES`, y `year` se **deriva**
de ella en vez de escribirse 8760: los dos valen lo mismo hoy por construcción, y derivarlo garantiza
que si alguien discute el mes promedio el año lo acompañe.

### El PDF

Se genera al vuelo con `pdfkit` y **devuelve un Buffer, no un stream**: son documentos de una a tres
páginas, y a cambio se gana poder fallar antes de haber mandado un solo byte. Con `doc.pipe(res)` un
error a mitad del armado deja al cliente con un 200 y un PDF truncado que no abre y no dice por qué.

**Las fuentes van embebidas y desde el repo** (`backend/assets/fonts`, DejaVu). Helvetica alcanzaría
para el castellano, pero el título, el nombre del panel y los rótulos de cada ítem son texto libre del
usuario y un solo carácter fuera de Latin-1 rompe el render entero. Resolverlas desde
`/usr/share/fonts` del host es exactamente lo que hace que el PDF salga distinto —o no salga— al
instalar el panel en otra máquina.

Todos los rótulos se guardan en `quote_items.breakdown` como **clave de i18n con sus variables, nunca
como texto**: si guardara «Cómputo del plan Básico», el PDF en inglés diría eso mismo. El idioma sale
del `Accept-Language` del pedido, que hubo que agregar a `apiDownload` — mandaba sólo
`Authorization`, así que toda descarga cuyo contenido depende del idioma salía en el idioma base
aunque el panel estuviera en inglés.

### Ningún importe distinto de cero se imprime como cero

Parece una obviedad y costó dos correcciones. El panel cobra por hora y prorratea por segundo, así
que los importes de este módulo van de **0,000114 a 732,00**: seis órdenes de magnitud que ningún
número fijo de decimales cubre. Con dos decimales, un presupuesto de **un minuto** salía impreso con
la columna de totales entera en `0,00` —el ítem, el desglose, el total y los créditos a cargar—, o
sea un documento que le decía a un cliente que todo era gratis.

Por eso `montoAuto` usa seis decimales por debajo de 1 y dos de ahí para arriba, `monto` quedó
privada y **sin valor por defecto** para que un sitio nuevo no pueda quedarse corto por omisión, y
`formatearMontoAuto` del frontend aplica el mismo criterio —que es lo que hace que la pantalla y el
papel digan el mismo número—. `test/quotePdf.test.js` lo fija.

Del mismo tirón salió algo peor: `quotes.period_hours` era `decimal(14,4)`, que redondeaba
`1/60 = 0,0166666…` a `0,0167`. El total se calcula al guardar con el valor exacto, pero el informe
de un presupuesto ya guardado se rearma multiplicando cada tarifa congelada por esa columna: cada
línea daba `0,000412` y el total seguía diciendo `0,000411`. **Las líneas no sumaban el total**, que
es lo último que se quiere ver en un papel que se le manda a un cliente. Ahora es `decimal(18,10)`.

### La etiqueta de la moneda NO se congela, y elige de qué lado va

Es la excepción a la regla del snapshot, y tiene fundamento: `billing_settings.currency` es una
**etiqueta libre** —por eso `i18n/format.ts` prohíbe `style: 'currency'`— que nombra la misma unidad
interna de crédito. Renombrarla de «créditos» a «$» no re-denomina nada: 305 créditos siguen siendo
305. Congelarla sólo lograría que los presupuestos viejos mostraran un nombre que ya no existe en el
panel. **Los importes quedan congelados; el nombre sigue al vigente.** `quotes.currency` se conserva
igual, como registro de cómo se llamaba al emitirlo.

Y de ahí sale `billing_settings.currency_position`: «créditos» va **detrás** del número y «$»
**delante**, y de cuál de las dos se trata no hay forma de darse cuenta mirando el texto sin
adivinar —`€` va detrás en casi toda Europa y `AR$` mide tres caracteres—. Es una decisión de quien
administra el panel, así que es un campo en Planes, con vista previa. El default es `suffix`, que es
exactamente lo que el panel hacía antes: una migración no puede cambiarle el aspecto a nadie.

La composición vive en **un solo lugar por lado**: `formatearConMoneda`/`envolverMoneda` en el
frontend y `conMoneda` en el PDF. Los textos del catálogo que antes decían `{balance} {currency}`
pasaron a tener **un solo hueco** con el importe ya compuesto — con dos, la posición dependía de cómo
estuviera escrita cada frase, que es la forma segura de que un idioma quede al revés.

### El precio de la red VPN estaba en cero y no se podía cambiar

`price_per_vpn_network_hour` existía en `billing_settings` desde que la VPN es facturable y
`billing.vpnNetworkRate` lo leía, pero **el seed no lo inicializaba, el tipo del frontend no lo
declaraba y la pantalla de precios no lo ofrecía**. O sea que toda red VPN valía 0, que es justo el
único concepto que este módulo vuelve obligatorio. Ya está expuesto y sembrado en 3/mes.

Detalle fino del seed: el bloque de precios por unidad está guardado por
`price_per_vcpu_hour === 0`, así que **en una base ya sembrada no corre nunca**. Agregar la columna
ahí adentro no habría arreglado nada en producción y nada habría fallado. Va en su propio `if`.

## Capacidad del host: el saldo dice si podés pagarlo, no si el server lo aguanta

`20260807000007_billing.js` borró `user_quotas` y dejó escrito que «lo que limitaba a un usuario
era `user_quotas`; ahora lo que lo limita es su saldo». Sigue siendo cierto **para el usuario**, y
era falso **para el servidor**: con saldo suficiente se podían vender 400 vCPU y 900 GB de RAM
sobre un host que tiene 32 y 186.

Ahora hay dos condiciones para crear una VM, y son preguntas distintas: `billing.assertCanAfford`
(¿puede pagarlo?) y `hostCapacity.assertCabe` (¿el host lo sostiene?). Ninguna implica a la otra.
Van juntas, en ese orden, dentro de la transacción del alta.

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

## Cuentas de prueba: el saldo acota el gasto, nunca acotó la cantidad

El modelo de este panel dice que a un usuario lo limita su saldo. Por eso
`20260807000007_billing` borró la tabla `user_quotas` con su `max_vms`, y para el **gasto** la
tesis es cierta. Para la **cantidad** nunca lo fue, y el día que se abrió el registro público
quedó a la vista.

`assertCanAfford` exige **un ciclo de cobro** —un minuto—, así que con la tarifa de una VM de
8 vCPU alcanzan milésimas de crédito para crear otra, y otra. Una sola cuenta de prueba, con los
0,126028 créditos del cupón de bienvenida, creó cinco VMs y se llevó 36 de los 48 vCPU del tope
del host. Nadie más pudo crear nada.

Y no se recupera solo. Como cuenta la sección de capacidad, lo comprometido **suma todas las VMs
sin mirar el estado**, con razón: una apagada tiene el disco reservado igual. Cuatro de esas cinco
estaban apagadas y seguían ocupando el hierro. Ni apagarse ni la suspensión por deuda devuelven
nada al pool; solo borrarlas.

`users.is_trial` nace en `true` y se apaga con el primer pago aprobado por la pasarela o a mano
desde la ficha del usuario. Una recarga que carga un administrador **no** saca del trial: no es un
pago verificado, y para el cobro por transferencia está el interruptor, que es una decisión con
una persona atrás.

Toda la política vive en `services/trialAccounts.js`, con el predicado y su `assert` juntos para
que no puedan divergir dos versiones de la misma regla.

### Cuatro límites, y ninguno es el saldo

**No puede pedir una IP pública dedicada.** Es el límite original y el más caro de no tener:
suspender una VM no libera su dirección, así que una cuenta que no paga retiene una de las 17
direcciones para siempre. `GET /network/options` devuelve el motivo (`trial`, `no_ips`,
`no_bridge`) y no un booleano, porque los tres se arreglan de formas distintas y el mensaje
equivocado manda a esperar algo que no desbloquea nada.

**No puede tener más de N VMs** (`app_settings.trial_max_vms`, 1 por defecto, `0` = sin tope). Se
cuentan **todas**, sin filtrar por estado: contar solo las activas dejaría a un trial insolvente
creando para siempre —se queda sin saldo, el sistema le apaga la VM, deja de contar, crea otra—,
que es literalmente el incidente. El chequeo toma un `FOR UPDATE` sobre la fila del usuario, o dos
altas simultáneas leen las dos «tiene 0» y las dos pasan un tope de 1.

**No puede elegir cualquier plan** (`plans.trial_allowed`). Acota el tamaño, que es la otra mitad
del problema: con el catálogo restringido a los planes chicos, una cuenta de prueba ocupa 1 vCPU en
vez de 8.

**Un administrador no puede ser trial.** No es una rareza, es una contradicción: `network/options`
calcula el motivo para *quien pregunta*, así que un admin marcado trial se ve el check de IP
deshabilitado en **todas** las altas que haga, incluidas las de clientes que sí pagaron, con un
cartel que le habla de comprar créditos. El PATCH rechaza el `true` y además fuerza el `false` al
promover a alguien, para que la incoherencia no entre por la otra puerta.

### El plan vedado se grisa, no se esconde

`enabled` saca el plan del catálogo porque un plan de baja no le interesa a nadie. `trial_allowed`
hace lo contrario a propósito: lo deja a la vista, opaco y no clickeable, con el motivo debajo. El
plan que un trial **no** puede tomar es justamente el argumento para que pague; esconderlo lo
convierte en una función que nadie sabe que existe.

La elegibilidad la resuelve el servidor (`selectable` y `not_selectable_reason` en `GET /plans`),
no la deduce la pantalla. No es sólo por no duplicar la regla: **el frontend no tiene forma
confiable de saber si el usuario es trial**. `AuthUser` no trae el flag, y el `reason: 'trial'` de
`network/options` está enmascarado por precedencia —con el bridge dedicado apagado, un trial recibe
`no_bridge`— así que reusarlo daría falsos negativos. Para lo que sí necesita el asistente,
`GET /billing/me` devuelve `is_trial`: esa respuesta ya es «las condiciones económicas de esta
cuenta», que es exactamente lo que el trial es.

### El borrado automático se cuelga de la suspensión, no de un reloj

La primera versión era un plazo fijo desde la creación. Es peor: el plazo es arbitrario —una VM de
veinte horas **con** saldo está en uso— y obliga a inventar un vencimiento cuando el panel ya tiene
uno que dice lo que queremos decir. Una cuenta de prueba sin créditos es una prueba **terminada**:
sus VMs ya están apagadas por el sistema y no vuelven salvo que alguien pague.

Al suspender por deuda, las VMs marcadas reciben su `trial_delete_after`
(`app_settings.trial_delete_after_hours`, 24 por defecto, `0` = no borrar nunca). Un barrido
horario las elimina cuando la fecha pasa.

Se guarda **la fecha y no un contador**, y eso compra dos cosas: el plazo queda congelado —bajar el
ajuste de 24 a 8 no le adelanta la ejecución a alguien a quien ya se le prometió un día— y el aviso
puede decir el día y la hora en vez de «en algún momento», que es la diferencia entre algo
accionable y una amenaza vaga. Se formatea con `DATE_FORMAT` en SQL: pasarla por `new Date()` la
correría tres horas, y una fecha equivocada en el correo es de las peores formas de estar mal
porque la persona planifica con ella.

### Las dos líneas que vuelven segura a la marca

`vms.created_by_trial` se pone al nacer y **no** se consulta el `is_trial` del dueño al borrar: la
cuenta dice qué es hoy, la VM dice de dónde viene. Pero una marca de procedencia que nadie apaga es
una bomba de tiempo, así que:

- **`salirDeTrial` la limpia** en todas las VMs del usuario, dentro de la transacción del pago
  aprobado. Sin eso, un cliente que pagó hace seis meses perdería su máquina el día que se quede en
  cero, porque nació durante la prueba. La marca dice «es una VM de prueba», no «alguna vez lo fue».
- **`liftSuspension` limpia la fecha.** Una VM que volvió a andar porque el dueño recargó seguiría
  con su sentencia escrita y el barrido la borraría **andando** — justo lo que la persona pagó por
  evitar.

El barrido revalida cada VM contra la base dentro del bucle, porque entre el `SELECT` y el borrado
el dueño pudo recargar; es la misma precaución que toma el barrido de pagos vencidos. Va con
`setTimeout` encadenado y un `try` **por VM**: una en pleno alta devuelve 409 desde `beginOp`, y sin
ese `catch` cancelaría el borrado de todas las demás. Filtra además por `managed` —las VMs adoptadas
del host no las creó el panel— y audita con actor `NULL` y `reason: trial_expired`, porque sin el
motivo una baja automática se lee igual que una que pidió el usuario. Es la primera acción
destructiva automática del panel.

### El correo que pasaba a mentir

`service.suspended` promete literalmente **«No se borró nada»**. Para una VM de prueba eso deja de
ser cierto, y mandarle esa promesa a quien está por perderla habría sido la peor forma posible de
estrenar un borrado automático. Va una plantilla hermana, `service.suspendedTrial`, con la fecha
exacta y que una recarga la conserva: **ese** es el aviso previo, y el margen es el plazo completo.
Un test verifica que las dos sigan existiendo por separado, para que nadie las unifique de vuelta.

El aviso posterior tampoco reusa `vm.deleted`, que termina en «si no pediste la baja, escribinos»:
acá nadie la pidió, y ese texto convertiría un final anunciado en la sospecha de que algo salió mal.

### La red VPN que el barrido se olvidaba

El barrido recuperaba el disco, el seed ISO, el dominio de libvirt, la IP del pool y las reglas de
nftables — y dejaba atrás la red VPN del dueño. Lo único que ataba esa red a la máquina era una fila
de `vpn_network_vms`, que se va sola por `ON DELETE CASCADE` sin que nadie se entere: la red quedaba
existiendo sin destino, reservando su bloque del rango **para siempre**. Y para siempre es literal,
porque a una cuenta que ya se quedó sin VMs el barrido no la visita nunca más.

Pasó de verdad: el 2026-08-11 se borró `trial001` y sobrevivió `vpntest`, con su `10.9.0.0/24`.

Ahora el barrido se la lleva, con tres condiciones deliberadamente **más estrictas** que las que
usaría el sentido común, porque esto destruye los pares de claves de todos los integrantes y no hay
forma de regenerar un privado — está cifrado en la fila y se va con ella:

- **Al dueño no le queda ninguna fila en `vms`**, y no «la red no autoriza ninguna VM». Lo segundo
  parece lo directo y está mal: una red **puede nacer vacía** a propósito, así que por ese estado
  pasa toda red recién creada.
- **El dueño sigue siendo `is_trial`.** Parece redundante, y no lo es: `created_by_trial` sobrevive
  a una transferencia, así que una VM nacida en la prueba puede terminar siendo de alguien que sí
  paga. Sin esta condición, el barrido le destruiría la VPN a esa persona por la **procedencia** de
  una máquina que le regalaron.
- **La red no es `billing_exempt`**, que es la marca de «esta no juega con las reglas de la plata».
  Una decisión explícita de un administrador no la pisa un barrido.

El borrado que pide un usuario desde el panel **no borra ninguna red**: sigue teniendo su cuenta y
puede crear otra máquina mañana. Ahí la respuesta correcta es suspender, que se deshace sola.

El desarme entero — cerrar el cobro, leer los peers antes de que el CASCADE se los lleve, sacarlos
del kernel, rehacer el firewall — vive en `services/vpnNetworks.js`, y lo usan los tres caminos: el
panel, el barrido y `scripts/limpiar-redes-vpn-huerfanas.js`. Ese script existe porque el arreglo
**no puede ser retroactivo**, y corre en seco salvo que se le pase `--apply`.

### El motivo de la suspensión mentía, y de eso dependía quién podía levantarla

`vpnEligibility` baja las redes cuyo dueño se quedó sin máquinas privadas activas, pero solo miraba
las que estaban **vivas**. Una red que ya estaba abajo **por deuda** y que después perdió su última
máquina conservaba el motivo viejo: decía «Sin créditos» cuando lo que le faltaba eran máquinas. Y
como `resumeIfSolvent` levanta por motivo exacto, **una recarga la revivía y la ponía a devengar**
para que el ciclo siguiente la bajara de nuevo.

Ahora ese caso se reetiqueta, y el orden de fuerza queda **sin-VM > deuda > manual**: sin-VM le gana
a la deuda porque pagar no le devuelve una máquina a nadie, y lo que decidió una persona no lo pisa
ninguna regla automática — por eso el filtro es una lista blanca de un motivo exacto y no un
«tiene algún motivo».

Lo delicado está en el predicado, y es lo contrario de lo que parece: quedarse sin saldo suspende
**todas** las VMs del usuario, así que **un deudor no tiene ninguna VM activa por definición**. Si
el reetiquetado usara ese predicado le cambiaría el motivo a la red de todos los deudores, y con el
motivo cambiado ninguna recarga las levantaría: el «pagué y sigue sin funcionar» de siempre, pero
permanente. Por eso cuenta como destino una VM **recuperable** — activa **o** suspendida por deuda,
que vuelve sola cuando el saldo se arregla. Una VM borrada no vuelve con ninguna recarga, y es la
única situación en la que la red se quedó sin destino de verdad. Hay un test que lo fija.

### Lo que estos límites todavía no garantizan

Acotan lo que puede hacer **cada** cuenta de prueba, no lo que pueden ocupar **todas juntas**. Nada
impide que se registren sesenta y que, dentro de su ventana, llenen el host y le nieguen lugar a
quien paga. La garantía dura sería una reserva de capacidad —un techo colectivo para los trials—, y
no está hecha: con una VM por cuenta y sólo planes chicos habilitados, la exposición por cuenta baja
de 8 vCPU a 1, y con eso alcanza mientras el volumen de registros sea el de hoy.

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

## Recarga de saldo: `currency` y `payment_currency` no son lo mismo

Y confundirlas es el error caro de este módulo:

- **`billing_settings.currency`** es una etiqueta libre que nombra la unidad interna. Hoy dice `$`
  y antes decía `créditos`. No denomina nada: cambiarla no re-denomina un solo saldo.
- **`payment_currency`** es plata de verdad, la que cobra Mercado Pago.

El puente es **`credit_price`**: cuántos pesos cuesta un crédito. Con `credit_price = 0` la compra
no se ofrece aunque el token esté puesto — un precio en cero regalaría el saldo — y ese es el
estado inicial. La pantalla de Planes muestra un plan real convertido al lado del campo, porque un
cero de más ahí vende barato todo el catálogo y no hay forma de que el panel lo valide.

### La unidad de venta es un ajuste, no una constante

La tarifa se guarda **siempre por hora** (`plans.price_per_hour`, `vms.hourly_rate`) y se cobra
prorrateada por segundo. En qué unidad se **escribe y se muestra** lo decide
`billing_settings.price_unit` — `minute` · `hour` · `day` · `month` · `year`, por defecto `month`—
y rige para todo el panel. Cambiarla no cambia ningún precio: un plan de 10 por mes pasa a leerse
0,0137 por hora y sigue costando lo mismo por segundo.

Vive junto a `currency_position` porque es la misma clase de decisión: cómo se escribe un importe
acá. Y es una sola para todo el catálogo a propósito — con una unidad por plan, dos planes dejarían
de poder compararse de un vistazo.

Las tarifas se guardan con `decimal(18,10)`: escribir un precio en una unidad grande lo DIVIDE para
llegar a la horaria, y con seis decimales «5 por mes» volvía a leerse **4,999770**. Los importes de
plata (`users.credits`, `credit_transactions.amount`) siguen con seis, que es la escala del dinero.

### El catálogo está en dólares, y `credit_price` es la cotización

Nunca se escribió en ningún lado, pero **un crédito es un dólar**. Se ve multiplicando cualquier
tarifa por las 730 horas que tiene un mes promedio:

| Concepto | tarifa por hora | × 730 h |
|---|---|---|
| Básico | `0.006849` | **US$ 5,00** |
| Estándar | `0.013699` | **US$ 10,00** |
| Avanzado | `0.027397` | **US$ 20,00** |
| Alto rendimiento | `0.054795` | **US$ 40,00** |
| IP pública | `0.010959` | **US$ 8,00** |
| Red VPN | `0.004110` | **US$ 3,00** |
| vCPU suelto | `0.003425` | **US$ 2,50** |
| GB de RAM suelto | `0.001370` | **US$ 1,00** |

Que salgan ocho números redondos no es casualidad: el catálogo se cargó pensando en dólares. Por
eso `credit_price` **no es un precio de venta, es una cotización** — el margen ya está en las
tarifas, y tocarlo para «ganar un poco más» re-denomina el catálogo entero de golpe.

### De dónde sale el `1650`

Puesto el **2026-08-09** sobre un MEP de **$1.528,10 venta**, más un 8%:

```
1650 ≈ 1528,10 × 1,08
```

Dos decisiones dentro de ese número:

- **Va el lado _venta_ y no el compra.** El panel recibe pesos, pero los costos que hay que tapar
  —las 17 IPs son 80 USD/mes— se pagan en dólares que hay que ir a *comprar*. Usar el compra deja
  la diferencia en contra en cada recarga.
- **El 8% no es margen.** Es la comisión de Checkout Pro (5-7% con IVA según el plazo de
  acreditación — **verificar el porcentaje real en el panel de MP**, cambia por cuenta) más un
  colchón chico para que un salto del dólar no deje vendiendo a pérdida antes de llegar a
  actualizarlo. Neteado, el crédito entra a ~1,01 USD.

### Hay que revisarlo, y la falla es silenciosa

`credit_price` es un número estático y el MEP se mueve. **Si el dólar sube y esto no se actualiza,
se está regalando saldo**, y nada en el panel lo avisa: las recargas siguen funcionando y las VMs
se siguen cobrando. Revisarlo **cada una o dos semanas** y después de cualquier salto grande.

Cambiarlo en caliente es seguro: el precio se congela en la fila de cada pago (ver más abajo), así
que quien esté en el checkout recibe lo que le prometió la pantalla. No hace falta reiniciar —
`billing.getSettings()` cachea 60 segundos.

Los topes de recarga son `min_topup_credits = 5` (un mes de Básico; por debajo de eso la comisión
fija de la pasarela se come el pago) y `max_topup_credits = 200`.

### El techo no es el hardware, son las IPs

Contexto para cuando haya que mover precios. Con 13 IPs libres —de 17, dos asignadas y dos
reservadas— y un cliente por IP, el máximo facturable a precios de Estándar + IP es de unos **234
créditos al mes**. El host no es el límite ni de cerca: 32 threads, 186 GB de RAM y 3,4 TB libres
dan para unas 40 VMs Estándar.

La salida no es subir `credit_price` —eso re-denomina todo y encarece a los clientes que ya
están— sino **vender VMs por NAT con puertos públicos en vez de IP dedicada**, que es algo que el
panel ya sabe hacer.

### El webhook tiene tres candados y hacen falta los tres

Es un endpoint **público que mueve dinero**. Cada candado tapa un agujero distinto, y ninguno se
manifiesta como un error visible cuando falta:

1. **La firma HMAC** (`mercadoPago.validarFirma`). Sin ella cualquiera acredita saldo con un POST.
   Sin `MP_WEBHOOK_SECRET` se rechaza, no se deja pasar: el síntoma de fallar cerrado —los pagos
   quedan `pending`— es visible y se arregla poniendo la variable; el contrario no se ve hasta que
   alguien se regala mil créditos.
2. **No creerle al aviso.** El cuerpo sólo dice *a qué* pago mirar; el estado se pide contra la API
   de Mercado Pago con nuestro token.
3. **El `UPDATE` condicional.** Mercado Pago **reintenta el mismo aviso por diseño**. Con la forma
   obvia (leer, ver que está `pending`, acreditar) dos avisos simultáneos leen los dos `pending` y
   el saldo entra dos veces. La transición es una sola sentencia atómica: si afecta 0 filas, no se
   acredita nada. Es la misma técnica que `promoCodes.canjear`.

El `UNIQUE(provider, external_id)` cierra el otro flanco, que es distinto: el UPDATE acota las
**acreditaciones** de una fila y el UNIQUE acota las **filas** de un pago.

### El navegador no acredita

Quien mueve el saldo es el webhook. La vuelta del usuario puede no ocurrir nunca —cierra la
pestaña— y puede ocurrir *antes* que el aviso, que es el caso normal. Por eso `GET /payments/:id`
no es una lectura pasiva: si la fila sigue pendiente, reconsulta contra Mercado Pago. Y si el
aviso nunca llegó —así que no tenemos su id— busca por `external_reference`. Sin ese segundo
camino, un webhook perdido deja al cliente pagado y sin saldo, y la única salida es un ticket.

### `credit_price` se congela en la fila del pago

Misma doctrina que `vms.hourly_rate` y `quotes.pricing_snapshot`: si la cotización cambia mientras
alguien está en el checkout, recibe los créditos que le prometió la pantalla.

### El canje de códigos no depende de la pasarela

`POST /promo-codes/redeem` acredita en el acto y se muestra siempre, aunque Mercado Pago no esté
configurado: es el camino por el que una recarga puede salir gratis. Es el mismo mecanismo del
registro con dos diferencias deliberadas — se acredita ya (la cuenta está verificada) y **el error
dice qué pasó** («ya lo usaste» en vez de «no sirve»), porque acá hay sesión y no hay ninguna
cuenta que enumerar.

### Dos topes por código, y por qué `use_index`

Cada código acota **el total** (`max_uses`) y **cuántas veces lo puede canjear una misma cuenta**
(`max_uses_per_user`). Son independientes: 1000 en total y 3 por cuenta, o al revés. En los dos,
vacío o `0` significa sin límite — el `0` se normaliza a `NULL` al guardar, así que en la base hay
una sola forma de decirlo y ninguna consulta tiene que acordarse de dos.

El de por cuenta **no existía**, y no era un tope puesto en uno: era el esquema. El
`UNIQUE(promo_code_id, user_id)` de `promo_redemptions` hacía que el segundo canje de una cuenta
chocara contra el índice. No había número que cambiar.

Borrarlo habría sido un retroceso. Ese índice es la mitad de una pareja: el `UPDATE` condicional
sobre `uses_count` acota el total y el UNIQUE acota por cuenta, y los dos existen porque un
`SELECT` seguido de un `INSERT` es una carrera que un código publicado en redes pierde. Por eso el
índice no se borró sino que **creció**: `use_index` numera los canjes de esa cuenta —1 el primero,
2 el segundo— y el UNIQUE pasa a ser de tres columnas. Dos canjes simultáneos de la misma cuenta
cuentan los mismos previos, calculan el mismo ordinal y uno choca, exactamente como antes.

Detalle que parece de ahorro y no lo es: los canjes se cuentan **siempre**, incluso con el tope en
ilimitado. El número no se usa solo para comparar, también *es* el `use_index` de la fila que se
inserta. Saltear la cuenta cuando no hay tope dejaría todos los canjes en `use_index = 1` y el
UNIQUE rechazaría el segundo — o sea que «ilimitado» sería el único valor roto.

Y el tope por cuenta se mira **antes** del `UPDATE` condicional: al revés se consumiría un uso del
tope global para después rechazar el canje, y ese uso no vuelve.

### Configurar Mercado Pago

1. https://www.mercadopago.com.ar/developers/panel/app → crear aplicación → **Checkout Pro**.
2. **Credenciales de producción** → copiar el *Access Token* a `MP_ACCESS_TOKEN`.
3. **Webhooks → Configurar notificaciones**: URL
   `https://api-vms.luchoxyz97.com/api/payments/webhook/mercadopago`, evento **Pagos**. Copiar la
   clave secreta a `MP_WEBHOOK_SECRET`.
4. `API_PUBLIC_URL` en el `.env` (va aparte de `PANEL_PUBLIC_URL`: el panel y la API viven en
   dominios distintos y el aviso lo recibe la API).
5. Reiniciar el backend. `credit_price` **ya está puesto en 1650** (ver «De dónde sale el `1650`»);
   se cambia en **Planes → Compra de créditos**.

Las variables ya están en el `.env` con las dos claves vacías, así que los pasos 2 y 3 son
completarlas. Mientras `MP_ACCESS_TOKEN` esté vacío la sección de compra no aparece, y eso es lo
esperado — no es un error de configuración.

**Cloudflare.** El webhook entra por `api-vms.`, que está detrás de Cloudflare. Si alguna regla le
presenta un desafío al robot de Mercado Pago, el aviso nunca llega y el pago queda `pending`. Hay
que dejar `/api/payments/webhook/*` sin *Bot Fight Mode* ni *Under Attack*.

## Próximos pasos

- **`docs/openapi.yaml` sigue congelado en la Fase 1 y ya le faltan tres subsistemas enteros**
  (presupuestos, capacidad y pagos). El archivo lo avisa arriba de todo y no se lo parchea de a
  pedazos a propósito: media spec al día y media mintiendo es peor que una que dice que no hay que
  creerle. La referencia viva es `docs/api.md`. Rehacerlo es un trabajo propio.
- **Nadie mira la capacidad del host salvo quien entre a Ajustes.** El día que el disco real se
  acerque a `min_free_disk_gb`, el primer aviso va a ser un alta rechazada. Un correo al superadmin
  al cruzar un umbral es media hora de trabajo y evita enterarse por un cliente.
- **Un pago devuelto (`refunded`) no descuenta el saldo.** Se marca en `payments` y ahí queda: sacar
  créditos automáticamente podría dejar a alguien en rojo con VMs corriendo, y eso se decide
  mirando. Hoy lo ajusta un administrador a mano desde la pantalla de usuarios.
- **Los pagos que quedan `pending` para siempre no se limpian solos.** Si alguien abandona el
  checkout, la fila queda ahí. No molesta —el historial es del usuario y dice «pendiente»— pero
  falta un barrido que los pase a `expired` a los N días, como hace la poda de `mail_queue`.
- **La compra es de monto libre y no hay paquetes.** Fue la decisión tomada; si algún día conviene
  ofrecer «500 / 1000 / 5000» con descuento por volumen, hace falta una tabla propia: `credit_price`
  es un solo número y no puede expresar un precio escalonado.
- **El captcha no cubre los formularios con sesión.** Los tickets de soporte tienen sólo el límite
  por IP que se les agregó. Alcanza mientras el registro esté frenado; si alguna vez se abre el alta
  sin verificación, hay que revisarlo.
- El cutover a deny-by-default no tiene botón en el panel, y ya **tampoco** está expuesto en
  `endpoints.ts`: se borró junto con el resto del código muerto, porque una operación irreversible a
  un import de distancia de un botón es un riesgo, no una comodidad. Se ejecuta con `curl` según el
  runbook. **Y sigue pendiente en este host**: verificado el 2026-08-13, `cutover_active = 0` y no
  hay ninguna entrada `network.cutover` en la auditoría, así que los puertos de las dos VMs de IP
  dedicada siguen sin filtro entrante. El runbook afirmaba que estaba hecho desde su primera
  versión; ya está corregido ahí también.
- Una VM no puede publicar el mismo puerto interno en dos puertos públicos: la tabla tiene un
  `unique(vm_id, private_port, protocol)`. No molestó hasta ahora, pero es una limitación real
  (por ejemplo, exponer el 443 en dos puertos distintos).
- **El build de plantillas de la rama cliente de Windows no termina solo.** Llega al escritorio y
  hay que disparar `setup.ps1` a mano con `type-into-vm.sh`. Se probaron los dos mecanismos que
  Windows ofrece (`FirstLogonCommands` y `SetupComplete.cmd`) y ninguno se ejecuta en una
  instalación fresca desde medio; el detalle está en `docs/plantillas.md`. No bloquea nada —las
  plantillas se arman una vez— pero es el paso manual que queda en todo el sistema.
- **La reinstalación usa siempre la misma plantilla.** Cambiar de sistema operativo sigue
  requiriendo borrar la VM y crearla de nuevo. Permitir elegir otra plantilla implica revalidar
  `min_disk_gb`/`min_memory_mb`, actualizar `os_family` y rotar el puerto publicado 22↔3389 si
  cambia de familia; nada de eso es difícil, pero es trabajo propio y no hacía falta todavía.
- **En Windows la contraseña sólo se puede restablecer con la VM encendida.** Es una limitación
  de Windows, no del panel (ver la sección «Restablecer la contraseña de una VM»). Si alguna vez
  hace falta cubrir la VM apagada, la única vía sin dejar una puerta trasera permanente sería
  arrancarla en segundo plano y usar el agente, con el progreso informado aparte.
