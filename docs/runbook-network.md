# Runbook — Firewall entrante por VM

Este documento cubre el **deny-by-default** del panel: qué hace, cómo se ejecutó, cómo se
revierte y cómo se opera el día a día. Lo referencian `src/routes/network.js` y la migración
`20260807000005_network_settings.js`.

> **Todo lo que sigue describe el modo `provider`** (`network_settings.operation_mode`), que es el
> de este host y el de cualquier instalación existente. Lo que cambia en modo `homelab` —una sola
> dirección de publicación, `masquerade` en vez de `snat`, sin marcado— está al final, en
> «[El firewall en modo laboratorio](#el-firewall-en-modo-laboratorio)». El aislamiento entre VMs,
> los cortes de la VPN y el deny-by-default son **idénticos en los dos**: es el mismo motor con
> otra topología.

## Estado

**El cutover NO está ejecutado en este host.** Verificado el 2026-08-13:
`network_settings.cutover_active = 0`, `cutover_at = NULL`, y no hay ninguna entrada
`network.cutover` en `audit_log`. Este documento decía lo contrario desde su primera versión —era
una afirmación escrita antes de ejecutarlo, y nunca se corrigió.

Se comprueba en un segundo, y conviene hacerlo antes de creerle a cualquier documento:

```bash
mysql -N -e "select cutover_active, cutover_at from network_settings where id=1" <base>
nft list chain inet vpscp forward | grep default-deny   # vacío para las VMs de IP dedicada
```

Consecuencia real mientras siga en 0: **cualquier puerto de una VM con IP dedicada está expuesto a
internet sin filtro** —son las dos VMs que existían antes del panel. Las VMs en NAT compartida no
dependen de este flag: su deny-by-default rige desde la primera (ver «VMs en NAT compartida»), y no
hay nada legacy que proteger ahí.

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

**El corte de egress NO lleva `ip daddr != @internos`.** Esta línea decía lo contrario y estaba
desactualizada: el generador emite `ip saddr <privada> ct state new counter drop` **sin excepción**
(`nftGenerator.js`, bloque de `natVms`), y el comentario que está ahí explica por qué se quitó.

El argumento original era que «el vecino de al lado no es internet» y que apagar el egress no debía
aislar a la VM de sus pares. Se descartó: «solo entrante» no admite excepciones, porque el caso en
que se apaga el egress es justamente el de una VM en la que ya no se confía. Con la excepción
puesta, una VM comprometida seguía pudiendo iniciar conexiones contra las demás máquinas del dueño
y contra los peers de la VPN.

Lo que sí conserva es la conectividad **entrante**: el drop es `ct state new` sobre lo que la VM
origina, así que las respuestas a lo que le entró siguen pasando y se puede entrar a arreglarla.
El corte de lo ya establecido lo hace `dropEstablishedEgress`.

**El `premark` excluye los destinos internos**, y eso es lo que hace que el tráfico VM↔VM funcione:
la marca manda el paquete a `ip rule ... fwmark 0x1 lookup 100`, y la tabla 100 tiene un único
`default dev wg0`. Sin la excepción, un paquete a una vecina se iría por el túnel.

### Con qué dirección salen las VMs en NAT

Es `network_bridges.nat_gateway_ip`, y se elige desde **Pool de IPs → editar la IP → «Usar esta IP
para la salida a internet de la NAT compartida»**. Marcarla reserva esa IP, libera la anterior y
regenera el ruleset.

```bash
nft list chain inet vpscp postrouting | grep snat     # la que rige ahora
```

Hasta 2026-08-13 solo se podía tocar en la pantalla de bridges, como texto libre sin ninguna
comprobación. Ese es el modo de romper todo el egress de una sola vez y sin dejar rastro: el SNAT
traduce a una dirección de origen que no vuelve, el ruleset es válido, `nft` lo acepta y ninguna
pantalla dice nada. Ahora una IP asignada a una VM se rechaza y una que no está en el pool devuelve
un aviso.

**No se puede dejar el bridge sin dirección de salida.** Un bridge NAT sin `nat_gateway_ip` no emite
regla de SNAT y sus VMs pierden internet; por eso desmarcar es un 400 y el único camino es marcar
otra.

### Redes internas: el este-oeste es deny total con opt-in

**Dos VMs no se ven por ser del mismo dueño.** Hasta el 2026-08-13 sí: `origenesPorVm` se armaba con
las `/32` de todas las máquinas del dueño. Ahora se arma con las de las máquinas que comparten una
red interna vigente (`vpc_networks` / `vpc_network_vms`, vía `services/vpcMembership.js`).

Una VM sin red interna y sin VPN **no declara set ni regla de accept**: cae en el `default-deny` por
VM. Eso es lo normal, no un síntoma.

Diagnóstico del reclamo típico, «dos máquinas mías no se ven»:

```bash
# 1. ¿Comparten una red interna vigente?
nft list set inet vpscp origenes_vm<N>     # la /32 de la vecina tiene que estar acá

# 2. Si el set no existe, no es el firewall: falta la red interna.
#    Se crea desde el panel, en Recursos -> Redes internas.

# 3. Si el set está bien y igual no pasa, revisar las DOS mitades de abajo:
#    sin ellas las reglas no se evalúan y todo se ve igual desde afuera.
```

Sacar una máquina de una red, apagarla o borrarla corta también los flujos **ya establecidos**
(`networkEngine.cortarAccesoInterno`, en los dos sentidos), salvo los pares que otra red interna del
mismo dueño siga uniendo.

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
consola local del panel, que no depende de la red del huésped.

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
   **Si el host se reinició hace poco, empezá por acá**: `systemctl status wg-quick@wg2`. El modo de
   falla es `Error: Invalid prefsrc address` seguido de `ip link delete dev wg2`, o sea que la
   unidad arrancó antes que `wg0` y se borró la interfaz al fallar. El arreglo permanente es el
   drop-in `wg-quick@wg2.service.d/orden.conf` (plantilla en `deploy/network/`, el porqué en el
   README, «VPN de acceso»); para el momento, `systemctl start wg-quick@wg2` alcanza, porque a esa
   altura `wg0` ya puso la dirección.
2. `iptables -L INPUT -n --line-numbers` — el `ACCEPT` del UDP 29000 tiene que estar en la
   **posición 2**, después del `DROP` de `wanip` y antes del catch-all de la IP del panel.
3. `wg show wg2 peers | wc -l` contra las filas de `vpn_peers` — si no coinciden, el reconcile no
   corrió: reiniciar el backend o esperar al ciclo.

### Si conecta pero las transferencias se cuelgan

Es el MTU. Desde el cliente, `ping -M do -s 1312` tiene que pasar y `-s 1313` fallar. Si pasa
cualquier tamaño, el `.conf` se importó sin la línea `MTU = 1340` y hay que volver a bajarlo.

---

## Después de un reinicio del host

> **Comprobado el 2026-08-19**, reiniciando el host a propósito a las 12:32 —la única prueba de
> todo esto que no se puede simular—. Fue el primer arranque desde el 17/08 en que `wg2` sube sola:
> `wg0` terminó a las 12:32:24.524 y `wg2` arrancó en ese mismo milisegundo y terminó 76 ms después,
> con la tabla 101 ya ruteando por `src 38.180.185.97`. En el arranque anterior, sin el drop-in, la
> misma unidad moría a los 43 ms con `Invalid prefsrc address` y se llevaba puesta la interfaz. Las
> dos VMs con la bandera —`desarollo-lucho` y `luchoxyz97`— volvieron solas y sin que nadie las
> tocara; `laboratorioii-oracle`, que estaba apagada, se quedó apagada. `systemctl --failed` vacío.

Cuatro capas encadenadas, y **el orden importa**: cada una necesita algo que puso la anterior.

| # | Qué levanta | Quién | Necesita de la anterior |
|---|---|---|---|
| 1 | `wanip` y `vmlan` | `networking.service` (ifupdown) | — |
| 2 | `wg-quick@wg0` | systemd | los bridges: le agrega `38.180.185.97/32` a `wanip`, las 16 rutas `/32` y todo el `iptables` |
| 3 | `wg-quick@wg2` | systemd, **ordenado con el drop-in** | la dirección del punto 2, para el `src` de su tabla 101 |
| 4 | `vpscp-backend` | systemd | la base y libvirt; repone los peers de la VPN en el kernel |
| 5 | Las VMs | libvirtd, por la bandera `autostart` | — |

Verificación de una pasada:

```bash
systemctl is-active networking wg-quick@wg0 wg-quick@wg2 vpscp-backend
ip route show table 101 | grep 38.180.185.97      # la VPN de acceso rutea
virsh list --all --autostart --name               # las que tienen que volver solas
virsh list --state-running --name                 # las que volvieron
journalctl -u vpscp-backend -b | grep -E 'vpn|autostart'
```

Las dos listas de `virsh` tienen que coincidir. Si una VM figura con autostart y no está corriendo,
libvirtd no pudo arrancarla: `journalctl -u libvirtd -b` y el log de la VM en
`/var/log/libvirt/qemu/<nombre>.log`. Y si una VM que tenía que volver **no** figura en la primera
lista, es que se redefinió a mano (`virsh define` no repone la bandera): se arregla encendiéndola
una vez desde el panel.

Lo que el backend loguea al arrancar, y qué significa:

| Línea | Qué pasó |
|---|---|
| `[vpn] sin reponer peers al arrancar: la interfaz wg2 no existe` | el punto 3 falló; ver «VPN de acceso (wg2)» acá arriba |
| `[autostart] <vm>: encendida y sin arranque automatico...` | le puso la bandera a una VM que no la tenía; normal la primera vez |
| `[vm] <vm> habia quedado trabada en una operacion a medio terminar` | el host se cayó en medio de un alta o un borrado |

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

---

## El firewall en modo laboratorio

Con `network_settings.operation_mode = 'homelab'`, `nftGenerator` emite la misma tabla con tres
diferencias. Ninguna es un caso especial pegado con cinta: cada una borra una pieza que solo existe
por el túnel.

### 1. La salida es `masquerade`, no `snat`

```
# provider
ip saddr 172.20.0.10  oifname "wg0"  snat to 38.180.185.90   comment "vm:7 salida 1:1"
ip saddr 172.20.0.0/24 oifname "wg0" snat to 38.244.199.186  comment "bridge:vmlan"

# homelab
ip saddr 192.168.100.0/24 oifname "eno1" masquerade          comment "bridge:vmlan (laboratorio)"
```

La dirección con la que ese host sale a internet se la da el router de la casa y **cambia sola**
—al reiniciar el módem, al vencer la concesión DHCP. Un `snat to` fijo escrito hoy deja a todas las
VMs sin internet el día que cambie, con un síntoma que no apunta a ningún lado. `masquerade`
resuelve la dirección por conexión, que es lo único que sobrevive a eso.

El `oifname` sale de `network_settings.uplink_interface` y es **obligatorio** en este modo: sin él
el `masquerade` no tiene a qué acotarse y terminaría enmascarando también lo que va hacia los peers
de la VPN.

Y no se emite **ningún** `snat to` de VM: `natVmsConPublica` y `legacyVms` quedan vacíos. Una VM
puede conservar su `ip_pool_id` de cuando el panel era proveedor —alternar de modo deliberadamente
no le saca la IP a nadie— y emitir su regla pondría un origen que este host no tiene. El kernel la
acepta sin chistar y las conexiones salen y no vuelve nada.

### 2. La cadena `premark` queda vacía

```
chain premark {
    type filter hook prerouting priority -150; policy accept;
}
```

El marcado (`fwmark 1`) manda el paquete a `ip rule ... lookup 100`, y esa tabla tiene un solo
route: `default dev wg0`. Sin túnel no hay tabla 100, y marcar solo lograría mandar el tráfico a una
tabla vacía. La cadena **se declara igual, vacía**: que aparezca y desaparezca según el modo haría
que dos instalaciones del mismo panel se vieran estructuralmente distintas, que es justo lo que
confunde a quien diagnostica comparando contra este runbook.

### 3. Se publica sobre la dirección del host, salvo que la VM tenga una propia

```
# provider — una dirección por VM
ip daddr 38.180.185.90 tcp dport 31022 dnat to 172.20.0.10:22

# homelab — la del host en la LAN, compartida por las que no tienen propia
ip daddr 192.168.1.50 tcp dport 31022 dnat to 172.20.0.10:22
ip daddr 192.168.1.50 tcp dport 31080 dnat to 172.20.0.11:80

# homelab — y una VM con dirección de la LAN propia, igual que en proveedor
ip daddr 192.168.1.60 tcp dport 31090 dnat to 172.20.0.12:90
ip saddr 172.20.0.12 oifname "eno1" snat to 192.168.1.60
```

**Una dirección del pool solo se emite si este host la tiene puesta en alguna interfaz.** Es el
filtro que impide que una VM que conservó su pública de cuando el panel era proveedor emita un
`snat` hacia una dirección que ya no existe acá: el kernel la acepta sin chistar y las conexiones
salen con un origen inválido —se van y no vuelve nada, con un síntoma que no apunta a ningún lado.
Si `ip -j` falla, el estado llega como `null` («no se pudo preguntar») y se confía en la base:
sacarle las reglas a máquinas que andaban por un problema de lectura sería peor.

Las que tienen dirección propia **no** se publican además sobre la del host: dos caminos a la misma
máquina anularían la mitad de para qué sirve tener una.

De ahí salen las reglas de operación que **no** valen en proveedor:

| | provider | homelab |
|---|---|---|
| Dos VMs con el mismo puerto público | permitido (cada una tiene su IP) | **rechazado**: el puerto es único en todo el panel, porque las que no tienen dirección propia comparten la del host |
| Puertos del host | irrelevante | **reservados**: 22, 80, 443, el de la API y el UDP de la VPN, más `reserved_host_ports` |
| Techo | 35565 (lo impone la red) | 65535, o `public_port_max` |
| VM sin IP pública | sin puertos, pestaña oculta | **con** puertos: es la forma normal de llegar |

El chequeo de unicidad y el de puertos reservados están en `networkEngine.openPort`, que es donde
hay alguien mirando que pueda elegir otro número. El generador emitiría las dos reglas y ganaría la
primera, en silencio.

Sin `publish_address` **no se emite ningún DNAT**, en vez de emitirlo mal. Un panel en ese estado
tiene las VMs igual de alcanzables por consola y por VPN; el `PUT /network/mode` no deja llegar ahí.

### 3b. `public_hostname` no entra al ruleset, y no es un olvido

`publish_address` va **cruda** adentro de un `ip daddr`, así que tiene que ser una IPv4. Un nombre
ahí es, en el mejor caso, una IP congelada en el momento de aplicar; en el peor —si no resuelve— un
ruleset entero inválido que `nftApply` no aplica y el panel cree que aplicó.

Por eso la dirección «desde internet» (`public_hostname`, que sí acepta un dominio o un DDNS) es
**de exhibición**: la usan la información de conexión, el `.rdp` y el correo de alta, y el generador
ni la recibe. Hay un test que comprueba que el texto del ruleset no la contiene.

Que un nombre sí sirva para la VPN (`vpn_endpoint_host`) no es una contradicción: ahí lo resuelve
WireGuard en el cliente, en cada handshake. La diferencia es **quién resuelve, y cuándo**.

Si en un `nft list table inet vpscp` aparece algo que no es una IP donde debería haber una, eso es
el bug: `grep` el ruleset por el nombre configurado.

### Lo que NO cambia

El aislamiento este-oeste por dueño (`origenes_vm<N>` con `/32`), los dos cortes totales de la VPN,
el `ct state invalid counter drop`, el corte de egress por VM, el ICMP explícito y el default-deny
por privada son **byte por byte el mismo código**. Se verificó con el ruleset de este host: el
generado por el código con soporte de modos es idéntico al `/etc/vpscp/rules.nft` que estaba
vigente.

### Redes de confianza: el único agregado

`network_settings.trusted_cidrs` mete esas subredes en el `origenes_vm<N>` de **toda** VM NAT, o sea
que la LAN de la casa llega a las máquinas enteras, como si fuera una red VPN. Solo se aplica en
modo laboratorio: en un proveedor esa subred sería la de un cliente cualquiera, y confiar en ella
abriría todas las VMs de todos los clientes entre sí.

**La precaución que se paga cara si falta**: un `set` con `flags interval` rechaza elementos
solapados, y un set inválido no tumba una regla sino **el ruleset entero** al validar —`nftApply`
deja la tabla vigente intacta y el panel cree que aplicó. Alguien escribe `192.168.0.0/16` y ahí
adentro caen las `/32` de sus propias VMs. Hay dos defensas y hacen falta las dos:

- `PUT /network/mode` rechaza los solapamientos contra las subredes NAT y el pool de la VPN, y
  **nombra el CIDR** que choca.
- `nftGenerator.sinSolapamientos()` descarta los que queden, para la VM que se crea *después* —ahí
  no hay ninguna pantalla mirando.

Para que las redes de confianza sirvan de verdad falta algo fuera del panel: **una ruta en el
router** hacia la subred de las VMs. Sin ella los equipos de la casa mandan ese tráfico a su gateway
por defecto. Ver `docs/instalacion.md` §3L.4.

### Lo que el panel deliberadamente NO hace en este modo

No pone el equivalente del `iptables -A INPUT -i wanip -j DROP` del paso 3.4. En
laboratorio las VMs **alcanzan los servicios del host** —el panel, el SSH, lo que haya— y esa es
una decisión del dueño del hardware, no del panel: en un laboratorio propio suele ser lo deseado, y
en el momento de alternar el panel no tiene forma de saber cuál de los dos casos es. Está
documentado en `docs/instalacion.md` §3L.4c, con la regla lista para pegar.

Tampoco administra el router de la casa: ni el reenvío de puertos hacia afuera ni la ruta estática
hacia la subred de las VMs. Las dos son necesarias para casos concretos y las dos están fuera del
alcance del panel.

### Alternar de modo

```bash
curl -X PUT https://<api>/api/network/mode \
  -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"operation_mode":"homelab","uplink_interface":"eno1","publish_address":"192.168.1.50","public_hostname":"casa.duckdns.org"}'
```

Regenera el ruleset entero en el acto y queda en `audit_log` como `network.mode.update`. Devuelve
`warnings` con lo que el panel no puede arreglar solo: la interfaz que no existe, la dirección que
no está puesta en ninguna interfaz, las VMs que quedaron con IP pública o en el bridge legacy.

Si el `nft -f` falla, **los ajustes quedan guardados igual** y el aviso lo dice. La base es la
verdad y el reconciliador la reaplica cada 15 minutos; revertir el guardado dejaría el caso peor
—ajustes viejos con reglas nuevas. Para forzarlo: `POST /api/network/resync`.

Verificación mínima después de alternar:

```bash
nft list chain inet vpscp postrouting   # masquerade con TU interfaz, ningún snat a una pública
nft list chain inet vpscp premark       # vacía
nft list chain inet vpscp prerouting    # los dnat sobre publish_address
```
