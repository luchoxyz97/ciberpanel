'use strict'

/**
 * Generacion pura (sin I/O) del ruleset nftables del panel, en una tabla
 * propia (`inet <nftTableName>`) separada de `ip filter`/`ip mangle`
 * (gestionadas por iptables-nft) para poder regenerarla completa sin tocar
 * reglas ajenas al panel.
 *
 * Mientras `cutoverActive` sea false, el motor SOLO genera DNAT de puertos +
 * SNAT de bridges nat_shared + bloqueo de egress: nunca deny-by-default
 * entrante, que romperia servicios hoy expuestos sin filtro en las VMs de
 * produccion. Ver migrations/20260807000005_network_settings.js. Ese gate NO
 * alcanza al filtrado entre VMs NAT, que rige desde la primera: no hay nada
 * legacy ahi que proteger (ver el bloque de `natVms` en `forward`).
 *
 * @param {string[]} internalSources CIDRs o IPs que, ademas de las subredes de
 *   los bridges NAT, cuentan como "internos" y pueden alcanzar los puertos
 *   abiertos de una VM NAT. Hoy llega vacio; existe para que el proyecto de VPN
 *   WireGuard sume sus peers sin tocar este generador.
 */

function buildRulesetText ({ tableName, bridges, vms, portForwards, internalSources = [], cutoverActive }) {
  const natBridges = bridges.filter(b => b.mode === 'nat_shared' && b.enabled && b.subnet_cidr && b.nat_gateway_ip)
  const dedicatedVms = vms.filter(v => v.bridge_mode === 'dedicated_ip' && v.ip_address)
  const natVms = vms.filter(v => v.bridge_mode === 'nat_shared' && v.private_ip)

  // El `Set` no es cosmetico: `flags interval` rechaza elementos solapados, y un
  // duplicado no tumba una regla sino el ruleset ENTERO al validar -- nftApply
  // deja la tabla vigente intacta y el panel cree que aplico.
  const internalNets = [...new Set([...natBridges.map(b => b.subnet_cidr), ...internalSources])]
  // El set se declara si ALGUNA regla lo va a referenciar, y las referencias
  // salen de dos lados distintos: `premark` (por bridge) y el bloque este-oeste
  // (por VM). No alcanza con mirar los bridges: deshabilitar `vmlan` con VMs NAT
  // ya creadas dejaria las reglas de esas VMs apuntando a un set inexistente, y
  // nft rechaza el ruleset COMPLETO -- el panel se quedaria sin poder aplicar
  // ningun cambio de red hasta que alguien lo volviera a habilitar.
  const hasNat = natBridges.length > 0 || natVms.length > 0

  const forwardsByVm = new Map()
  for (const pf of portForwards) {
    if (!forwardsByVm.has(pf.vm_id)) forwardsByVm.set(pf.vm_id, [])
    forwardsByVm.get(pf.vm_id).push(pf)
  }

  const lines = []

  // add+flush primero: `add table` es idempotente (no falla si ya existe), y
  // el flush deja la tabla vacia para que la redefinicion de abajo sea una
  // reconstruccion completa y atomica, no un merge incremental con lo previo.
  lines.push(`add table inet ${tableName}`)
  lines.push(`flush table inet ${tableName}`)
  lines.push(`table inet ${tableName} {`)

  // Set NOMBRADO y no la lista repetida dentro de cada regla, por cuatro motivos
  // en orden de peso:
  //
  //  1. Es lo unico que sostiene el requisito de extensibilidad. El proyecto de
  //     VPN WireGuard agrega y quita peers en caliente: con el set eso es un
  //     `nft add element inet vpscp internos { 10.8.0.7 }`, una syscall. Con
  //     listas inline, cada peer obliga a regenerar y reaplicar el ruleset
  //     completo, y el conjunto queda duplicado dentro de cada regla de cada VM.
  //  2. El ruleset deja de crecer O(vms x origenes).
  //  3. `nft list set inet vpscp internos` contesta "quien es interno" de una.
  //  4. Lookup en hash contra una comparacion por elemento.
  //
  // CONTRAPARTIDA: el motor hace `flush table` en cada sync, asi que lo agregado
  // en caliente se pierde en el proximo `syncAllRules()`. La lista viva tiene
  // que persistirse en la base y entrar por `internalSources`; el `add element`
  // sirve para propagar rapido, no para recordar.
  if (hasNat) {
    lines.push('    set internos {')
    lines.push('        type ipv4_addr')
    lines.push('        flags interval')
    lines.push('        comment "origenes habilitados a alcanzar los puertos abiertos de las VMs NAT"')
    // Sin elementos se omite la linea entera: `elements = { }` no parsea.
    if (internalNets.length) lines.push(`        elements = { ${internalNets.join(', ')} }`)
    lines.push('    }')
  }

  lines.push('    chain prerouting {')
  lines.push('        type nat hook prerouting priority dstnat; policy accept;')
  // Una VM con IP dedicada ya recibe el trafico por ruteo directo: el DNAT solo
  // hace falta cuando hay que TRADUCIR el puerto. Con publico == privado no hay
  // nada que traducir, y emitirlo igual meteria a la conexion en el camino de
  // NAT sin ganar nada -- justo lo que no se quiere para los servicios legacy
  // (correo, HTTPS) que se registran con su puerto real.
  for (const v of dedicatedVms) {
    for (const pf of (forwardsByVm.get(v.id) || [])) {
      if (pf.public_port === pf.private_port) continue
      lines.push(`        ip daddr ${v.ip_address} ${pf.protocol} dport ${pf.public_port} dnat to ${v.ip_address}:${pf.private_port} comment "vm:${v.id}"`)
    }
  }
  lines.push('    }')

  lines.push('    chain postrouting {')
  lines.push('        type nat hook postrouting priority srcnat; policy accept;')
  for (const b of natBridges) {
    lines.push(`        ip saddr ${b.subnet_cidr} oifname "wg0" snat to ${b.nat_gateway_ip} comment "bridge:${b.name}"`)
  }
  lines.push('    }')

  // Marca fwmark 1 en lo que entra por cada bridge nat_shared, igual que ya
  // hace el sistema (fuera de esta tabla) para `wanip`: sin esto, el trafico
  // de vuelta de una VM NAT no se enrutaria por la tabla 100 / wg0.
  //
  // El `ip daddr != @internos` NO es una optimizacion: es lo que hace que el
  // trafico entre VMs funcione. La marca manda el paquete a
  // `ip rule ... fwmark 0x1 lookup 100`, y la tabla 100 tiene UN SOLO route,
  // `default dev wg0`. Sin la excepcion, un paquete de una VM a su vecina de
  // 172.20.0.0/24 matchea ese default y se va por el tunel -- fuera del host y
  // fuera de la subred. Excluyendo los destinos internos, ese trafico se queda
  // en la tabla `main`, donde esta la ruta conectada del bridge.
  lines.push('    chain premark {')
  lines.push('        type filter hook prerouting priority -150; policy accept;')
  for (const b of natBridges) {
    lines.push(`        iifname "${b.name}" ip daddr != @internos meta mark set 1 comment "bridge:${b.name}"`)
  }
  lines.push('    }')

  lines.push('    chain forward {')
  lines.push('        type filter hook forward priority filter + 10; policy accept;')

  // Va PRIMERO, antes que nada. La politica de la cadena es `accept`, asi que
  // todo lo que no matchee una regla pasa: sin esta linea, un paquete que
  // conntrack marca `invalid` -fuera de ventana, un RST tardio, un flujo que no
  // pudo seguir- esquiva tanto el deny-by-default entrante como el corte de
  // egress, porque ninguno de los dos matchea `ct state new`.
  //
  // Descartarlo es lo estandar y no rompe trafico legitimo: `invalid` significa
  // que el kernel no pudo asociar el paquete a ninguna conexion conocida. El
  // `counter` esta para poder comprobarlo -- si creciera de forma sostenida
  // sobre una VM sana, seria la señal de que algo si dependia de esos paquetes.
  lines.push('        ct state invalid counter drop comment "invalid"')

  // --- Corte TOTAL: VMs CON IP publica dedicada ------------------------------
  // Una VM con IP publica esta expuesta directamente a internet, asi que
  // deshabilitar su salida tiene que aislarla del todo: entrante y saliente.
  //
  // Van ANTES del accept de established a proposito: si fueran despues, las
  // conexiones ya abiertas lo esquivarian y el bloqueo no se notaria.
  //
  // `counter` no cambia el comportamiento, pero es la unica forma de comprobar
  // desde el host que el bloqueo esta actuando: sin el, un toggle que funciona
  // y uno que no se ven identicos.
  for (const v of dedicatedVms) {
    if (!v.internet_egress) {
      lines.push(`        ip saddr ${v.ip_address} counter drop comment "vm:${v.id} egress-disabled (saliente)"`)
      lines.push(`        ip daddr ${v.ip_address} counter drop comment "vm:${v.id} egress-disabled (entrante)"`)
    }
  }

  lines.push('        ct state established,related accept')

  // --- VMs SIN IP publica (NAT compartida) -----------------------------------
  //
  // Una VM NAT es INALCANZABLE desde internet, sin excepcion: no se emite ni un
  // solo DNAT desde la IP compartida hacia una IP privada. Lo que sigue no es un
  // firewall de borde sino uno ESTE-OESTE: define que puertos suyos alcanzan los
  // ORIGENES INTERNOS (@internos -- hoy las otras VMs del bridge, manana los
  // peers de la VPN WireGuard).
  //
  // Para que estas reglas se evaluen de verdad hacen falta dos cosas que no
  // estan aca: `<port isolated='yes'/>` en la interfaz libvirt y el prefijo /32
  // en el huesped (ver libvirtXml y vmProvisioning). Sin eso, dos VMs del mismo
  // bridge son on-link entre si, el switch las conecta en L2 y el paquete nunca
  // pasa por este hook -- ademas `br_netfilter` no esta cargado en este host, o
  // sea que nftables tampoco ve lo puenteado. Serian reglas decorativas.
  //
  // Este bloque NO va detras de `cutoverActive`, a diferencia del de las VMs
  // dedicadas. El cutover existe para proteger servicios legacy que llevaban
  // años expuestos sin filtro; no hay ni una VM NAT en produccion, asi que no
  // hay nada legacy que romper y el deny-by-default entre VMs tiene que valer
  // desde la primera VM que se cree, no desde una operacion manual futura.

  // Corte de egress: SOLO saliente y solo hacia afuera. `ip daddr != @internos`
  // porque deshabilitar la SALIDA A INTERNET no debe aislar a la VM de sus
  // pares -- el vecino de al lado no es internet, y el toggle dice "internet".
  // Sin esa condicion, apagarle el egress a una VM le cortaria tambien el acceso
  // al servicio de la otra VM del mismo proyecto, que es lo unico que el usuario
  // NO pidio apagar. El corte de lo ya establecido lo hace `conntrack -D -s` en
  // networkEngine.setEgress.
  for (const v of natVms) {
    if (!v.internet_egress) {
      lines.push(`        ip saddr ${v.private_ip} ip daddr != @internos ct state new counter drop comment "vm:${v.id} egress-disabled (saliente)"`)
    }
  }

  for (const v of natVms) {
    const byProtocol = new Map()
    for (const pf of (forwardsByVm.get(v.id) || [])) {
      // `private_port` y no `public_port`: sin DNAT no hay traduccion, el puerto
      // que llega es el que escucha la VM. `openPort` ya los fuerza iguales en
      // este modo, pero leer el privado deja explicito cual es el que manda.
      if (!byProtocol.has(pf.protocol)) byProtocol.set(pf.protocol, new Set())
      byProtocol.get(pf.protocol).add(pf.private_port)
    }
    for (const [protocol, ports] of byProtocol) {
      const list = [...ports].sort((a, b) => a - b).join(', ')
      // `dport` a secas, no `ct original proto-dst` como en las dedicadas: aquel
      // rodeo existe porque el DNAT de `prerouting` ya reescribio el puerto
      // antes de llegar a esta cadena. Aca no hay DNAT que deshacer, el puerto
      // que se ve es el real, y el protocolo va implicito en el matcher.
      lines.push(`        ip saddr @internos ip daddr ${v.private_ip} ${protocol} dport { ${list} } ct state new counter accept comment "vm:${v.id} allowed-ports (interno)"`)
    }
    // Mismo criterio que en las dedicadas: el deny-by-default es de PUERTOS. Sin
    // esta linea el drop de abajo se lleva el ping y se pierde la herramienta
    // mas basica para saber si la VM vecina esta viva.
    lines.push(`        ip saddr @internos ip daddr ${v.private_ip} icmp type echo-request ct state new counter accept comment "vm:${v.id} icmp (interno)"`)
    // Deliberadamente SIN `ip saddr`: cierra contra todo origen, no solo contra
    // los internos. Internet no deberia poder llegar igual -no hay DNAT y la
    // 172.20/16 no es ruteable-, pero eso depende de que nadie agregue un DNAT
    // por error; esta linea lo hace depender de nftables.
    lines.push(`        ip daddr ${v.private_ip} ct state new counter drop comment "vm:${v.id} default-deny (interno)"`)
  }
  // --- Deny-by-default entrante (solo con el cutover ejecutado) --------------
  // El puerto se matchea con `ct original proto-dst`, que es el destino del
  // paquete TAL COMO LLEGO de internet, antes de cualquier traduccion.
  //
  // No se puede usar `dport` a secas: esta cadena es del hook filter y corre
  // DESPUES del DNAT de `prerouting` (hook nat, prioridad dstnat = -100), asi
  // que ahi el puerto ya fue reescrito al privado. Con `dport <publico>` no
  // matchearia nada y el default-deny se comeria el trafico; con
  // `dport <privado>` matchearia de mas: un RDP directo al 3389 y uno que entro
  // por el 24580 ofuscado llegan aca identicos, y la ofuscacion de puertos
  // -que la spec pide explicitamente- no serviria para nada. El tuple original
  // de conntrack es lo unico que distingue los dos casos.
  //
  // Se agrupa por protocolo con `meta l4proto` porque `ct original proto-dst`
  // no lo discrimina por si solo: sin eso, abrir 53/udp abriria tambien 53/tcp.
  if (cutoverActive) {
    for (const v of dedicatedVms) {
      const byProtocol = new Map()
      for (const pf of (forwardsByVm.get(v.id) || [])) {
        if (!byProtocol.has(pf.protocol)) byProtocol.set(pf.protocol, new Set())
        byProtocol.get(pf.protocol).add(pf.public_port)
      }
      for (const [protocol, ports] of byProtocol) {
        const list = [...ports].sort((a, b) => a - b).join(', ')
        lines.push(`        ip daddr ${v.ip_address} meta l4proto ${protocol} ct original proto-dst { ${list} } ct state new counter accept comment "vm:${v.id} allowed-ports"`)
      }
      // El deny-by-default de la spec es de PUERTOS. Sin esta linea, el drop de
      // abajo tambien se lleva el ICMP y la VM deja de responder ping desde
      // internet, que es la herramienta mas basica para diagnosticarla.
      lines.push(`        ip daddr ${v.ip_address} icmp type echo-request ct state new counter accept comment "vm:${v.id} icmp"`)
      // `counter` por el mismo motivo que en el bloque de egress: es la unica
      // forma de comprobar desde el host que el filtro esta actuando. Sin el,
      // un deny-by-default que funciona y uno que no se ven identicos.
      lines.push(`        ip daddr ${v.ip_address} ct state new counter drop comment "vm:${v.id} default-deny"`)
    }
  }
  lines.push('    }')

  lines.push('}')
  return lines.join('\n') + '\n'
}

module.exports = { buildRulesetText }
