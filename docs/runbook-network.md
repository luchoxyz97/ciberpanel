# Runbook — La red del ciber

Qué reglas escribe el panel, cómo se verifica que están puestas, y cómo sacarlas
si algo sale mal.

**El resumen, para el que llegó apurado:** una PC del ciber tiene exactamente dos
permisos —salir a internet y hablar con nadie más—, el ruleset entero son cinco
reglas, y borrar la tabla no deja al host sin red.

---

## Lo que hay

```bash
nft list table inet cibercp
```

Cinco reglas y tres cadenas. Es todo:

| Cadena | Regla | Para qué |
|---|---|---|
| `postrouting` | `snat`/`masquerade` de `172.21.0.0/24` saliendo por otra interfaz | La salida a internet |
| `premark` | marca `0x1` a lo que sale del bridge hacia afuera de la subred | Manda ese tráfico a la tabla de ruteo 100, o sea al túnel |
| `forward` | `ct state invalid drop` | Lo que conntrack no puede asociar a nada |
| `forward` | `ct state established,related accept` | Las respuestas |
| `forward` | `iifname ciberlan oifname ciberlan drop` | **Una PC no alcanza a otra** |
| `forward` | `iifname ciberlan accept` | La salida |
| `forward` | `oifname ciberlan ct state new drop` | Nada entra sin invitación |

### El ruleset es de tamaño constante

No crece con la cantidad de máquinas. `nftGenerator` toma el nombre del bridge y
el perfil, **no la lista de VMs**: cien sesiones generan exactamente estas cinco
reglas. Antes crecía con cada máquina y cada puerto publicado, y llegó a 713
líneas de generador; hoy son 164.

### `premark` no es opcional en este host

Sin esa cadena, el tráfico de las VMs sale por la ruta por defecto del host y no
por el túnel. La marca `fwmark 1` es lo que lo desvía a la tabla 100. Es
específico de esta instalación —lo impone `/etc/wireguard/wg0.conf`— y por eso
vive en el *perfil*, no escrito a mano en el generador.

### Y `masquerade` tampoco alcanza en este host

`masquerade` usa la dirección de la interfaz de salida. Acá la salida es `wg0`,
cuya dirección es la punta de un `/30` privado (`10.0.0.2`), y el proveedor del
otro lado sólo rutea de vuelta las públicas que asignó. Con `masquerade` las
máquinas quedan **con NAT, con ruta, con DNS y sin internet**.

Por eso `network_bridges.nat_gateway_ip`: la dirección con la que sale el ciber.
Hoy es `38.180.185.97`, la pública del host. Vacía, el generador vuelve a
`masquerade`, que es lo correcto si algún día el host sale derecho por su NIC.

Se siembra desde `VM_SALIDA_IP` (`.env`) y **está en el `merge` del seed**: si
viviera sólo en la base, el próximo despliegue la dejaría en `null` y las
máquinas se quedarían sin internet sin que nadie tocara nada.

**Cómo se lee la falla.** Es la más cara de diagnosticar que tiene esta tabla,
porque todo lo demás se ve sano: el huésped tiene IP, ruta por defecto y pinguea
al bridge; `forward` cuenta paquetes; el NAT cuenta flujos. La única señal está
en conntrack —todos los flujos `[UNREPLIED]` traducidos a una dirección
privada— y en un `tcpdump -ni wg0`, donde se ven los SYN salir con el origen
equivocado y no volver nunca. Pasó el 2026-08-22 con `win10` y `win11`, y mandó
a buscar el problema adentro de Windows, que era el único lado sano.

---

## El aislamiento: dos capas, y hacen falta las dos

1. **`<port isolated='yes'/>` en el XML del dominio** (`libvirtXml.js`). Es la
   real: el bridge no reenvía un solo cuadro entre puertos aislados, así que dos
   sesiones no se ven **ni por ARP**.
2. **El `drop` de `forward`**. Es el respaldo, y está para el día en que alguien
   defina un dominio a mano sin la primera.

La segunda sola no alcanzaría: dos VMs en el mismo bridge y la misma subred se
hablan por el switch virtual sin pasar nunca por `forward`. Por eso la que manda
es la del XML — y por eso el prefijo que se le inyecta al huésped es `/32` y no
`/24`: con `/24` quedarían on-link entre sí.

### Verificarlo

Desde una sesión, contra la dirección de otra:

```bash
ping -c2 172.21.0.X          # tiene que fallar
nmap -Pn -p- 172.21.0.X      # todo cerrado o filtrado
ping -c2 172.21.0.1          # el gateway del host: también falla
```

Y desde el host, mirando que el contador del `drop` suba:

```bash
nft list chain inet cibercp forward | grep "no alcanza a otra"
```

---

## Regenerar las reglas

```bash
curl -X POST https://api-vms.luchoxyz97.com/api/network/resync \
  -H "Authorization: Bearer $TOKEN"
```

`nftApply` hace **`delete table` y redefine el ruleset completo**, nunca `flush`.
Antes de aplicar corre `nft -c -f`: un ruleset que no compila no llega jamás al
kernel, que es lo que evita dejar el host sin red por un error de sintaxis.

> **El peligro del nombre de la tabla.** Dos paneles con el mismo
> `NFT_TABLE_NAME` se borran las reglas mutuamente, y el que pierde deja a sus
> máquinas sin salida. Es el error más caro posible y el más fácil de cometer —
> basta con copiar un `.env`. Por eso el valor por defecto vive en
> `config/index.js` y no se confía en el archivo.

---

## Rollback

El botón de pánico. Saca **todo** lo que el panel escribió, sin tocar el firewall
del host:

```bash
systemctl stop cibercp-backend
nft delete table inet cibercp
```

Después de eso las VMs se quedan sin salida a internet —el NAT era del
panel—, pero el host sigue andando: nginx, el SSH y el túnel no dependen de esa
tabla. Para volver, `systemctl start cibercp-backend`: reaplica solo al arrancar.

---

## Las dos máquinas que no son del ciber

`luchoxyz97` y `laboratorioii-oracle` son anteriores al panel y **su red no la
genera esto**. Viene del `PostUp` de `/etc/wireguard/wg0.conf` y de la
configuración de adentro del huésped.

Están importadas al panel pero con `xml_gestionado_por_panel = 0`, y esa marca es
la que las protege: el panel nunca les reconstruye el XML —donde vive el
`<interface>`— ni les reescribe la red por el guest agent. Ni al arrancarlas, ni
con «reparar red», que el backend rechaza con un 409.

**Borrar la tabla `cibercp` no las afecta.** Se verificó midiendo contadores: su
SNAT y su ruteo son del host, no del panel.

---

## Rotación de direcciones

Las sesiones se reciclan cada pocos minutos, así que una dirección privada vuelve
a entregarse enseguida y el inquilino nuevo heredaría los flujos del anterior. Al
liberarla:

1. `conntrack -D -s <ip>` y `conntrack -D -d <ip>`.
2. La dirección entra en `ips_en_enfriamiento` por 120 s.

Dos minutos y no dos horas: con un `/24` y sesiones cortas, un enfriamiento largo
agota las direcciones antes que las sesiones — y quedarse sin direcciones es peor
que el riesgo que evita.

Verificar que la limpieza corrió, después de liberar una:

```bash
conntrack -L 2>/dev/null | grep 172.21.0.X    # no tiene que quedar nada
```

---

## Después de un reinicio del host

El panel **no** carga las reglas al bootear el sistema: las carga al arrancar el
backend. Como `cibercp-backend` tiene `WantedBy=multi-user.target`, en la
práctica se aplican solas — pero el orden importa si alguna vez se arranca a mano:

```bash
systemctl status cibercp-backend        # ¿arrancó?
nft list table inet cibercp | wc -l     # ~20 renglones si está puesta
virsh list --all                        # las VMs con autostart vuelven solas
```

Si la tabla no está y el backend sí, forzar un `resync`.

---

## Problemas frecuentes

**«Una VM no tiene internet.»** Mirar en este orden, que es de más probable a
menos:

```bash
nft list table inet cibercp | grep 'salida a internet'  # ¿está la regla, y con qué dirección?
conntrack -L -s 172.21.0.0/24 | head             # ¿los flujos vuelven, o son [UNREPLIED]?
ip route show table 100                          # ¿la tabla del túnel tiene default?
ip rule | grep 'fwmark 0x1'                      # ¿la regla que la usa?
wg show wg0                                      # ¿el túnel está vivo?
```

Si **todos** los flujos figuran `[UNREPLIED]` y traducidos a una dirección
privada, el problema es la dirección de salida: ver más abajo.

**«El ping desde el host a una VM falla.»** Es lo esperado y no indica nada: la
respuesta vuelve por el bridge y se descarta. Para saber si una máquina está
viva, el guest agent:

```bash
virsh qemu-agent-command --timeout 5 <vm> '{"execute":"guest-get-osinfo"}'
```

**«Cambié algo y no pasó nada.»** Hay dos firewalls en este host y es la
confusión más común. El del panel es la tabla `inet cibercp` y gobierna la red de
las **máquinas**; el del host es `iptables` y gobierna quién llega al
**servidor**. El panel nunca escribe en el segundo.
