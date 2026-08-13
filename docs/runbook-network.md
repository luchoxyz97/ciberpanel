# Runbook — Firewall entrante por VM

Este documento cubre el **deny-by-default** del panel: qué hace, cómo se ejecutó, cómo se
revierte y cómo se opera el día a día. Lo referencian `src/routes/network.js` y la migración
`20260807000005_network_settings.js`.

## Estado

**Cutover ejecutado el 2026-08-07** (`network_settings.cutover_active = 1`, registrado en
`audit_log` como `network.cutover`). Antes de esa fecha, cualquier puerto de cualquier VM
estaba expuesto a internet sin filtro.

## Qué hace

Con el cutover activo, la cadena `forward` de la tabla `inet vpscp` termina con este bloque
**por cada VM que tenga IP pública dedicada**:

```
ip daddr <ip> meta l4proto tcp ct original proto-dst { <puertos públicos> } ct state new counter accept
ip daddr <ip> icmp type echo-request ct state new counter accept
ip daddr <ip> ct state new counter drop
```

Tres cosas que no son obvias y que conviene no "simplificar":

**El puerto se matchea con `ct original proto-dst`, no con `dport`.** Esta cadena es del hook
`filter` y corre *después* del DNAT de `prerouting` (hook `nat`, prioridad `dstnat` = -100), así
que ahí el puerto destino ya fue reescrito al privado. Con `dport <público>` no matchearía nunca
y el `drop` se comería todo; con `dport <privado>` matchearía de más — un RDP directo al 3389 y
uno que entró por el 24580 ofuscado llegan al `forward` **idénticos**, y la ofuscación de puertos
que pide la spec no serviría para nada. El tuple original de conntrack es lo único que distingue
los dos casos.

**El `accept` de established va primero.** Un cambio de reglas no corta lo que ya está abierto:
una sesión SSH o una descarga en curso sobreviven al cutover. Lo que se corta son las conexiones
**nuevas**.

**El ICMP echo se acepta explícitamente.** El deny-by-default de la spec es de *puertos*; sin esa
línea, el `drop` también se lleva el ping y la VM deja de responder al diagnóstico más básico.

El bloque **no aplica a las VMs en NAT compartida**, que tienen el suyo propio y con otro
criterio: ver «VMs en NAT compartida» más abajo.

## VMs en NAT compartida

Desde el 2026-08-07 toda VM nueva nace en `vmlan` con **IP privada**, y desde el 2026-08-08 esa
privada **no se va nunca**: la IP pública es un agregado opcional que se pide explícitamente, se
cobra aparte, y se puede sacar y volver a poner sin tocar la red de adentro de la VM.

Las dos IPs se reparten el trabajo así:

| | IP privada (siempre) | IP pública (opcional) |
|---|---|---|
| Quién llega | los orígenes de confianza del dueño | internet |
| Qué puertos | **todos**, sin enumerar | solo los publicados |
| Se configura | sola | pestaña Puertos |

**Los puertos existen únicamente para publicar hacia internet.** Una VM sin IP pública no tiene ni
puede tener forwards: `openPort` la rechaza con un 400 y `provisionDefaultPorts` devuelve `null`.
Pedirle a alguien que enumere puertos para su propia red interna es una segunda lista que dice lo
mismo que la primera y que se olvida de actualizar.

Reglas por VM NAT, en orden:

```
ip saddr @origenes_vm<N> ip daddr <priv> ct state new counter accept   # interno: la máquina entera
ip daddr <priv> meta l4proto tcp ct original proto-dst { <públicos> } ct state new counter accept
ip daddr <priv> icmp type echo-request ct state new counter accept
ip daddr <priv> ct state new counter drop                             # default-deny
```

A diferencia del bloque de las dedicadas, este **no está detrás del cutover**: no hay ninguna VM
NAT legacy que proteger, así que el deny-by-default entre VMs rige desde la primera que se cree.

Cinco cosas que no son obvias:

**«Desbloqueado por defecto» significa desde los orígenes de confianza, no desde cualquiera.** La
primera regla abre la máquina entera, pero `@origenes_vm<N>` contiene las **`/32`** de las otras VMs
del mismo dueño más las subredes VPN que tengan **esa** VM autorizada — nunca `172.20.0.0/24`, que
es una sola subred compartida por todos los clientes del panel. Meter ahí la subred del bridge sería
confiar en las VMs de desconocidos, y es exactamente el bug que tuvo este set durante un rato.

**El `accept` de lo publicado va con `ct original proto-dst` y no con `dport`.** Antes acá no había
DNAT que deshacer y alcanzaba `dport`; ahora sí lo hay, y para cuando el paquete llega al hook
`filter` el puerto destino ya fue reescrito al privado. Con `dport <público>` no matchearía nunca,
y con `dport <privado>` matchearía de más y la ofuscación no serviría para nada.

**El `drop` final va deliberadamente SIN `ip saddr`.** Cierra contra todo origen, no solo contra
los internos, y ahora eso pesa más que antes: mientras la VM no tuvo pública, internet no llegaba
porque no había DNAT y la `172.20/16` no es ruteable; con pública sí hay DNAT, y lo único que
separa «llega al 443 publicado» de «llega a cualquier puerto» es esta línea. Comprobado inyectando
un SYN con origen `1.2.3.4` contra el puerto **abierto** de una VM NAT: el contador de
`allowed-ports` no se movió y el de `default-deny` subió.

**Sacar la IP pública borra los forwards, no los guarda.** `switchNetwork` los elimina de
`vm_port_forwards` en la misma transacción que devuelve la IP al pool. Conservarlos «por si vuelve»
dejaría filas que apuntan a una IP que ya es de otro cliente, y el día que se le asigne otra pública
se republicarían solos puertos que nadie pidió. La privada, en cambio, no se toca: la VM sigue
andando y sigue alcanzable desde adentro.

**El corte de egress lleva `ip daddr != @internos`.** Deshabilitar la *salida a internet* no debe
aislar a la VM de sus pares: el vecino de al lado no es internet, y el toggle dice «internet».
Sin esa condición, apagarle el egress a una VM le cortaría el acceso al servicio de la otra VM del
mismo proyecto. (`conntrack -D -s` sí borra de más al aplicarlo — no sabe expresar «menos estos
destinos» — así que hay un corte único en el instante del toggle; la reconexión funciona.)

**El `premark` excluye los destinos internos**, y eso es lo que hace que el tráfico VM↔VM funcione:
la marca manda el paquete a `ip rule ... fwmark 0x1 lookup 100`, y la tabla 100 tiene un único
`default dev wg0`. Sin la excepción, un paquete a una vecina se iría por el túnel.

### Sin `<port isolated='yes'/>` + `/32`, estas reglas son decorativas

Dos VMs del mismo bridge con máscara `/24` son on-link entre sí: el switch las conecta en L2 y el
paquete **nunca pasa por el hook `forward`** del host. En este host, además, **`br_netfilter` no
está cargado** (`/proc/sys/net/bridge/` no existe), así que nftables tampoco intercepta lo
puenteado. Por eso cada VM NAT lleva **las dos cosas**:

- `<port isolated='yes'/>` en su interfaz libvirt (`services/libvirtXml.js`), que impide el
  tráfico puerto-aislado → puerto-aislado;
- prefijo **`/32`** en el huésped (`services/vmProvisioning.js`), que hace que mande todo al host.

Uno solo no alcanza: con `/24` e isolation, el ARP al vecino se pierde y el este-oeste queda
**roto** en vez de filtrado. El `/32` es además lo que vuelve el filtro *enforceable* contra un
huésped que se reconfigure la máscara desde adentro.

Verificación de que la isolation actúa, desde la consola de una VM NAT:

```bash
ip route add <ip-vecina>/32 dev eth0     # simula un huésped hostil salteando el gateway
nc -w4 -vz <ip-vecina> 80                # debe seguir fallando: "No route to host"
```

### El set `internos`

Los orígenes habilitados viven en un **set nombrado** de nftables, no repetidos dentro de cada
regla. Hoy contiene las subredes de los bridges NAT; existe así para que el proyecto de VPN
WireGuard sume sus peers con un `nft add element` en vez de regenerar el ruleset entero.

> **Contrapartida**: el motor hace `flush table` en cada sync, así que **lo agregado en caliente se
> pierde en el próximo `syncAllRules()`**. La lista viva tiene que persistirse en la base y entrar
> por el parámetro `internalSources` de `buildRulesetText`; el `add element` sirve para propagar
> rápido, no para recordar.

Un elemento duplicado en el set no tumba una regla: `flags interval` rechaza solapamientos y nft
rechaza el **ruleset completo** al validar, dejando la tabla vigente intacta sin que el panel lo
note. Por eso el generador deduplica antes de emitirlo.

### Puertos: los tres modos

| | Dedicada (legacy) | NAT + pública | NAT sin pública |
|---|---|---|---|
| Público ≠ privado | no, es un solo número | sí, hay DNAT | — |
| Techo de 35565 | aplica | aplica | — |
| Rango 30000-35565 reservado | sí | sí | — |
| Piso de puerto | 1 | 1 | — |
| Puerto de fábrica | SSH/RDP ofuscado | SSH/RDP ofuscado | **ninguno** |
| Pestaña Puertos en el panel | visible | visible | **oculta** |

`dedicated_ip` es el modo de las dos VMs que existían antes del panel, con la IP pública
configurada adentro del huésped. No se crean más y `switchNetwork` las rechaza: migrarlas es una
operación aparte, y una de ellas es un servidor de correo cuyo SPF y rDNS dependen de esa IP.

**El piso de puerto es 1, no 1024.** Reservar los puertos privilegiados tiene sentido cuando los
inquilinos comparten una IP; acá cada VM publica sobre la suya y el DNAT está acotado por
`ip daddr`, así que dos VMs pueden tener el 80 abierto sin pisarse. La única IP que sí compartiría
puerto con el host es `38.180.185.97` —donde escucha nginx—, y por eso está `reserved` en `ip_pool`
y el asignador nunca la entrega. Con el piso en 1024 no se podía publicar un sitio web.

El puerto de fábrica es `kind=user` a propósito: el dueño lo tiene que poder cerrar. Fue `system`
—que exige `network.ports.manage.system`, permiso que un usuario común no tiene— como seguro contra
dejarse afuera de la propia máquina. Ese seguro ya no hace falta: la consola del panel entra aunque
la VM no tenga red, y las redes VPN llegan a la máquina entera. Querer esconder del todo el RDP y
no poder es un caso de uso legítimo, no un error a evitar.

## Puertos preservados

Las VMs creadas por el panel reciben su forward de sistema (SSH o RDP ofuscado) al aprovisionarse.
Las que ya existían antes del panel no tenían ninguno, así que se cargaron a mano con
`scripts/backfill-legacy-ports.js`:

| VM | Puertos | Por qué |
|---|---|---|
| `luchoxyz97` | 80, 443 | HTTPS y la renovación HTTP-01 de certbot |
| | 25, 465, 587 | Postfix: SMTP entre servidores, SMTPS implícito, submission |
| | 993, 995, 143, 110 | Dovecot: IMAPS/POP3S y sus variantes con STARTTLS |
| `pterodactyl` | *ninguno* | **Decisión explícita del operador**: entra al corte cerrada. No es un olvido |
| `testwin` | 24580 → 3389 | RDP ofuscado, generado por el panel |

**No se registró SSH en ninguna de las dos VMs legacy**, también a propósito. El rescate es la
consola VNC del panel, que no depende de la red del huésped.

Para agregar puertos después del corte se usa el panel (pestaña de red de la VM) o
`POST /api/vms/:id/ports`. Ojo con dos límites que son de la infraestructura, no del código:
nada por encima de **35565** recibe tráfico, y el rango 30000-35565 está reservado para los
puertos ofuscados.

## Rollback

Inmediato, deja pasar todo sin tocar el resto de la tabla:

```bash
nft flush chain inet vpscp forward
```

Dura hasta el próximo `syncAllRules()` (cualquier cambio de red desde el panel, o el reconcile
periódico). Para revertir de verdad:

```sql
UPDATE network_settings SET cutover_active = 0 WHERE id = 1;
```

```bash
curl -X POST http://192.168.15.2:8080/api/network/resync -H "Authorization: Bearer <token>"
```

Hay un snapshot del ruleset previo al corte en `/root/nft-pre-cutover.rules`.

## Verificar que está actuando

**Desde el host no se puede probar una VM**: la regla `iifname "wanip" drop` de `ip filter INPUT`
descarta las respuestas, así que `ping`, `curl` y cualquier socket TCP contra una VM dan timeout
aunque el servicio esté perfecto. No es un síntoma, es esa regla. Lo que sí sirve:

```bash
nft list chain inet vpscp forward       # los counters son la prueba directa
```

El `accept` de `allowed-ports` de una VM con tráfico real tiene que crecer, y el `default-deny`
también — internet escanea las IPs públicas sin parar. Un contador de `default-deny` en cero
sobre una IP pública que lleva horas arriba significa que las reglas **no** se están evaluando.

## Probar el motor sin tocar el firewall del host

`VPSCP_NFT_DRY_RUN=1` hace que `nftApply` valide el ruleset con `nft -c -f` y **no lo aplique**: lo
deja en `/etc/vpscp/rules.nft.dryrun` para leerlo, sin tocar `rules.nft` ni el kernel.

```bash
VPSCP_NFT_DRY_RUN=1 node scripts/loquesea.js
```

Existe porque probar esto a mano requería pisar el `require.cache` de `nftApply` **antes** de que
`networkEngine` lo capturara. Un `require` en el orden equivocado —que es facilísimo de escribir—
convierte una prueba en una escritura real al firewall, con VMs ficticias adentro. Ya pasó una vez.

Se lee en cada llamada, no al cargar el módulo, y **avisa por consola cada vez que actúa**: si
alguien lo deja puesto en producción, el firewall dejaría de actualizarse en silencio, y eso sería
peor que el problema que resuelve. Nunca va en `.env`.

```bash
conntrack -L | grep ASSURED | grep 'dst=<ip-vm>'    # tráfico real de terceros completando handshake
```

`ASSURED` es bidireccional: si aparece, la VM está recibiendo y contestando.

## Operación

`network.cutover` es un permiso **exclusivo de superadmin** y de una sola vez: el endpoint
responde `409` si ya está activo. `network.resync` regenera el ruleset desde la base y es la
herramienta para cualquier sospecha de drift — el motor siempre aplica el ruleset **completo**,
nunca incremental, así que un `resync` deja la tabla exactamente igual a lo que dice la base.

## VPN de acceso (wg2)

Tres sets de nftables, y la distinción importa:

| Set | Qué contesta | Contenido |
|---|---|---|
| `internos` | ¿es un **destino** interno? | subredes NAT + el CIDR entero de la VPN |
| `origenes_base` | ¿este **origen** llega a una VM que ninguna red autoriza? | subredes NAT |
| `origenes_vm<N>` | ¿este **origen** llega a la VM N? | subredes NAT + las subredes de las redes VPN que la tienen elegida |

El set es por **VM** y no por dueño: así una red puede llegar a dos de las tres máquinas de su
dueño. Con un set por dueño, todas sus VMs compartían el mismo y sus redes daban el mismo acceso.

El CIDR de la VPN está en `internos` porque `premark` usa `ip daddr != @internos`: sin eso la
respuesta de una VM NAT a un peer se marca, cae en la tabla 100 y se va por `default dev wg0` —
fuera del host. Y **no** está en `origenes_base`, porque entonces cualquier peer alcanzaría
cualquier VM.

### El ruleset se reconstruye con `delete table`, no con `flush table`

`nft flush table` vacía las cadenas pero **no borra los sets**: sobreviven con sus elementos, y uno
que se vuelve a emitir conserva los viejos y les suma los nuevos. Con un único set no se notaba;
con un set por dueño era una **fuga entre usuarios** — al borrar una red VPN su subred quedaba en
`origenes_u<N>` para siempre, y el allocator se la entrega después a otro usuario.

El generador emite `add table` + `delete table` + definición completa, los tres en el mismo archivo,
o sea en una sola transacción: no hay instante en que la tabla no exista. Hay un test que lo
comprueba contra el kernel (`test/nftGenerator.vpn.test.js`).

### Verificar

```bash
wg show wg2                                    # peers cargados y último handshake
nft list set inet vpscp origenes_vm4           # qué orígenes alcanzan la VM 4
nft list table inet vpscp | grep 'vpn:'        # los dos cortes, con sus counters
```

Los `counter` de `vpn: integrantes aislados` y `vpn: sin salida a internet` son la única forma de
distinguir un bloqueo que actúa de uno que no existe. Como siempre en este host, **no se comprueba
con `ping` ni `curl` desde el host**: la regla `iifname wanip drop` descarta la respuesta.

### Si nadie puede conectarse

1. `ip link show wg2` — ¿está levantada? Si no: `wg-quick up wg2`.
2. `iptables -L INPUT -n --line-numbers` — el `ACCEPT` del UDP 29000 tiene que estar en la
   **posición 2**, después del `DROP` de `wanip` y antes del catch-all de la IP del panel.
3. `wg show wg2 peers | wc -l` contra las filas de `vpn_peers` — si no coinciden, el reconcile no
   corrió: reiniciar el backend o esperar al ciclo.

### Si conecta pero las transferencias se cuelgan

Es el MTU. Desde el cliente, `ping -M do -s 1312` tiene que pasar y `-s 1313` fallar. Si pasa
cualquier tamaño, el `.conf` se importó sin la línea `MTU = 1340` y hay que volver a bajarlo.

---

## Apagar la oferta de IP pública dedicada

Cuando el rango de IPs deja de estar disponible —se cae el proveedor del túnel, se vence el
alquiler, queda solo el internet residencial— el panel tiene que dejar de entregarlas. Son **dos
operaciones distintas** y en ese orden:

### 1. Cortar la entrega (instantáneo y reversible)

**Pool de IPs → «Oferta de IP pública dedicada»**, interruptor. Requiere `network.public_ip.manage`
(solo superadmin).

Apagarlo NO le saca la IP a nadie: deja de asignarlas en altas y en cambios de red. El asistente
muestra el motivo `disabled`, que es distinto de «no hay IPs libres» a propósito: al usuario no lo
destraba ni pagar ni esperar.

Por API:

```bash
curl -sX PUT https://api-vms.luchoxyz97.com/api/network/dedicated-ip \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"enabled": false}'
```

### 2. Mover las VMs que ya tienen una

**«Revisar impacto y migrar a NAT compartida»**. Muestra a cuántas VMs y a cuántos clientes afecta
antes de tocar nada, y **no se deshace**: la dirección vuelve al pool y puede tomarla otra cuenta,
así que quien la vuelva a pedir va a recibir una distinta. Avisar antes si hay DNS o listas de
permitidos apuntando a la actual.

No exige apagar las VMs: en el modelo nuevo la pública es un NAT 1:1 del host y sacarla no toca la
interfaz del huésped. La tarifa se liquida al precio viejo y recién después baja.

## Migrar una VM del modelo anterior (`dedicated_ip`)

Las VMs cuyo bridge es `dedicated_ip` **no entran** en la migración automática: ahí la IP pública
está configurada *adentro* del huésped, así que sacarla es reconfigurarle la red al sistema
operativo invitado. La migración las salta con `legacy_dedicated_ip` y hay que hacerlas una por una.

> **Esta VM va a quedar sin red hasta que termines el paso 4.** No empieces sin acceso a la consola
> del panel y sin un respaldo del disco.

### Paso a paso

1. **Preflight.** Dice si se puede y qué va a pasar. No escribe nada.

   ```bash
   curl -s https://api-vms.luchoxyz97.com/api/vms/<ID>/migrate-to-nat/preview \
     -H "Authorization: Bearer $TOKEN"
   ```

   Con la VM encendida devuelve `aplicable: false`. Es a propósito.

2. **Apagar la VM** desde el panel (o `virsh shutdown <nombre>`).

3. **Aplicar.** Asigna una IP privada, mueve la interfaz al bridge `vmlan` con `virsh update-device`
   —solo la interfaz, no se regenera el XML: estas VMs suelen ser adoptadas y tienen configuración
   que el generador del panel no conoce—, libera la pública al pool, borra los puertos publicados y
   recalcula la tarifa.

   ```bash
   curl -sX POST https://api-vms.luchoxyz97.com/api/vms/<ID>/migrate-to-nat \
     -H "Authorization: Bearer $TOKEN"
   ```

   La respuesta trae `next_steps` con la IP privada y el gateway concretos.

4. **Reconfigurar la red adentro del huésped, por consola.** El sistema operativo sigue teniendo
   escrita la IP pública vieja, así que va a arrancar sin red. La consola del panel funciona igual
   porque no depende de la red de la VM.

   En Debian/Ubuntu con netplan, reemplazar el contenido de `/etc/netplan/*.yaml`:

   ```yaml
   network:
     version: 2
     ethernets:
       enp1s0:
         addresses: [<IP_PRIVADA>/32]
         routes:
           - to: default
             via: <GATEWAY>
             on-link: true
         nameservers:
           addresses: [1.1.1.1, 1.0.0.1]
   ```

   y `netplan apply`. El `/32` con `on-link` no es un capricho: es el mismo esquema que usan las VMs
   nuevas (ver `## VMs en NAT compartida` más arriba).

5. **Verificar** antes de darla por migrada: encenderla, `ping 1.1.1.1` desde adentro, y confirmar en
   el panel que la ficha muestra la IP privada y ninguna pública.

### Si quedó sin red y la consola tampoco responde

La consola serie es independiente de la red, así que si tampoco entra el problema no es esta
migración. Ver `## Rollback` más arriba.

### Volver atrás

No hay endpoint de vuelta, y la IP vieja puede haberla tomado otra VM. Para devolverle una pública:
editar la VM desde el panel y tildar «IP pública» —le va a tocar **otra** dirección— y después
reconfigurar la red adentro del huésped otra vez.
