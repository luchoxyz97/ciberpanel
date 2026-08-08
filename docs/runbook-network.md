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

Desde el 2026-08-07 el bridge por defecto de una VM nueva es `vmlan` (IP privada + SNAT). La IP
pública dedicada se pide explícitamente y se cobra aparte.

**Una VM NAT es inalcanzable desde internet, sin excepción**: el generador no emite ni un solo
DNAT desde la IP compartida hacia una IP privada. Lo que sí tiene es un **firewall este-oeste**,
que define qué puertos suyos alcanzan los *orígenes internos*:

```
ip saddr @internos ip daddr <priv> tcp dport { <puertos> } ct state new counter accept
ip saddr @internos ip daddr <priv> icmp type echo-request ct state new counter accept
ip daddr <priv> ct state new counter drop
```

A diferencia del bloque de las dedicadas, este **no está detrás del cutover**: no hay ninguna VM
NAT legacy que proteger, así que el deny-by-default entre VMs rige desde la primera que se cree.

Cuatro cosas que no son obvias:

**El `accept` va con `dport` y no con `ct original proto-dst`.** Aquel rodeo existe porque en las
dedicadas el DNAT de `prerouting` ya reescribió el puerto antes de llegar al hook `filter`. Acá no
hay DNAT que deshacer: el puerto que se ve es el que escucha la VM.

**El `drop` final va deliberadamente SIN `ip saddr`.** Cierra contra todo origen, no solo contra
los internos. Internet no debería llegar igual —no hay DNAT y la 172.20/16 no es ruteable—, pero
eso depende de que nadie agregue un DNAT por error; la línea lo hace depender de nftables.
Comprobado inyectando un SYN con origen `1.2.3.4` contra el puerto **abierto** de una VM NAT: el
contador de `allowed-ports` no se movió y el de `default-deny` subió.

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

### Puertos: qué cambia respecto de una VM dedicada

| | Dedicada | NAT |
|---|---|---|
| Público ≠ privado | sí, hay DNAT | **no**, es un solo número |
| Techo de 35565 | aplica | **no** (el tráfico no entra por el host) |
| Rango 30000-35565 reservado | sí | **no** (no hay nada que ofuscar) |
| Puerto de fábrica | SSH/RDP ofuscado, `kind=system` | 22/3389 real, `kind=user` |

El puerto de fábrica de una VM NAT es `kind=user` a propósito: el dueño lo tiene que poder cerrar,
y `system` exige `network.ports.manage.system`, que un usuario común no tiene.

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

```bash
conntrack -L | grep ASSURED | grep 'dst=<ip-vm>'    # tráfico real de terceros completando handshake
```

`ASSURED` es bidireccional: si aparece, la VM está recibiendo y contestando.

## Operación

`network.cutover` es un permiso **exclusivo de superadmin** y de una sola vez: el endpoint
responde `409` si ya está activo. `network.resync` regenera el ruleset desde la base y es la
herramienta para cualquier sospecha de drift — el motor siempre aplica el ruleset **completo**,
nunca incremental, así que un `resync` deja la tabla exactamente igual a lo que dice la base.
