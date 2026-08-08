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
 *   los bridges NAT, cuentan como DESTINO interno. Hoy lo llena la VPN con su
 *   CIDR completo (ver `vpnCidr`).
 * @param {string|null} vpnCidr El pool entero de la VPN WireGuard.
 * @param {Object<string,string[]>} vpnSubnetsByVm `vm_id` -> subredes de las
 *   redes VPN habilitadas que tienen autorizada ESA VM.
 *
 * SOBRE LOS SETS. Hay dos preguntas distintas y NO se pueden contestar con el
 * mismo set, aunque durante un tiempo se intento:
 *
 *   - `internos`       ¿es un DESTINO interno? Subredes NAT + el CIDR entero de
 *                      la VPN. Lo usan `premark` y el corte de egress.
 *   - `origenes_vm<N>` ¿este ORIGEN es de confianza para la VM N? Las `/32` de
 *                      las otras maquinas de su dueño + las subredes de las
 *                      redes VPN que la tienen autorizada.
 *
 * El CIDR de la VPN TIENE que ser destino interno -- sin eso la respuesta de una
 * VM a un peer se va por wg0 y se pierde -- pero NO puede ser origen de
 * confianza para todos, o el integrante de un usuario alcanzaria las VMs de
 * cualquier otro.
 *
 * `origenes_vm<N>` lleva `/32` y no la subred del bridge, y esa es la diferencia
 * entre "mis maquinas" y "las maquinas de todos los clientes del panel":
 * `172.20.0.0/24` es una sola subred compartida por todos.
 *
 * SOBRE LOS PUERTOS. La lista de puertos gobierna UNICAMENTE la exposicion a
 * internet, y por eso solo existe en una VM con IP publica. Hacia adentro no hay
 * lista: quien esta en `origenes_vm<N>` llega a la maquina entera. Pedir dos
 * listas para expresar un permiso es pedir que se desincronicen, y en una VM con
 * IP publica ni siquiera alcanzaria -- una fila de `vm_port_forwards` abre el
 * puerto a internet y a la red interna a la vez.
 */

function buildRulesetText ({
  tableName, bridges, vms, portForwards,
  internalSources = [], vpnCidr = null, vpnSubnetsByVm = {},
  cutoverActive
}) {
  const natBridges = bridges.filter(b => b.mode === 'nat_shared' && b.enabled && b.subnet_cidr && b.nat_gateway_ip)

  // DOS MODELOS CONVIVEN, y la diferencia esta en donde vive la IP publica.
  //
  //  - LEGACY (`dedicated_ip`): la publica esta configurada ADENTRO del huesped y
  //    la VM cuelga de `wanip`. Es como nacieron las VMs de produccion, y sus
  //    reglas son las de siempre. No se toca: mudarlas exigiria reconfigurarles
  //    la red por dentro, y una de ellas es un servidor de correo cuyo saliente
  //    depende de salir con su propia IP.
  //  - NUEVO (`nat_shared`): el huesped SOLO conoce su IP privada, fija y para
  //    siempre. La publica, si la tiene, es del HOST y se publica con NAT 1:1
  //    hacia la privada. Agregarla o quitarla no toca al huesped ni la interfaz:
  //    son reglas, y por eso tampoco invalida el .conf de la VPN.
  //
  // La combinacion `nat_shared` + `ip_address` no existia antes de este modelo,
  // asi que sirve de discriminador sin agregar una columna.
  const legacyVms = vms.filter(v => v.bridge_mode === 'dedicated_ip' && v.ip_address)
  const natVms = vms.filter(v => v.bridge_mode === 'nat_shared' && v.private_ip)
  const natVmsConPublica = natVms.filter(v => v.ip_address)

  // El `Set` no es cosmetico: `flags interval` rechaza elementos solapados, y un
  // duplicado no tumba una regla sino el ruleset ENTERO al validar -- nftApply
  // deja la tabla vigente intacta y el panel cree que aplico.
  const natSubnets = natBridges.map(b => b.subnet_cidr)
  const internalNets = [...new Set([...natSubnets, ...internalSources])]

  /**
   * Los ORIGENES en los que confia cada VM: las otras VMs de SU DUENO, mas las
   * subredes de las redes VPN que la tienen autorizada.
   *
   * Son las `/32` de cada VM del dueno y NO la subred del bridge, que es la
   * diferencia entre "mis maquinas" y "las maquinas de todos los clientes del
   * panel": `172.20.0.0/24` es una sola subred compartida por todos.
   */
  const privadasPorDueno = new Map()
  for (const v of natVms) {
    if (!privadasPorDueno.has(v.owner_user_id)) privadasPorDueno.set(v.owner_user_id, [])
    privadasPorDueno.get(v.owner_user_id).push(v.private_ip)
  }

  const origenesPorVm = new Map()
  for (const v of natVms) {
    const propias = (privadasPorDueno.get(v.owner_user_id) || []).filter(ip => ip !== v.private_ip)
    const vpn = vpnSubnetsByVm[v.id] || []
    const elementos = [...new Set([...propias, ...vpn])]
    if (elementos.length) origenesPorVm.set(String(v.id), elementos)
  }

  // Las VMs legacy solo abren su acceso pleno a las redes VPN que las autorizan.
  //
  // Antes este set llevaba TAMBIEN las subredes NAT, porque se reusaba el mismo
  // para dos reglas de semanticas distintas: la de puertos (donde las subredes
  // NAT corresponden) y la de acceso pleno (donde no). El efecto era que
  // cualquier VM NAT, de cualquier usuario, alcanzaba en TODOS los puertos a una
  // VM legacy autorizada en alguna VPN -- sin ser su dueno ni estar en la red.
  for (const [vmId, subnets] of Object.entries(vpnSubnetsByVm)) {
    if (!Array.isArray(subnets) || !subnets.length) continue
    if (!legacyVms.some(v => String(v.id) === String(vmId))) continue
    origenesPorVm.set(String(vmId), [...new Set(subnets)])
  }

  // `internos` se declara si ALGUNA regla lo va a referenciar: `premark` (por
  // bridge), el corte de egress (por VM) y el bloque de la VPN. No alcanza con
  // mirar los bridges -- deshabilitar `vmlan` con VMs NAT ya creadas dejaria sus
  // reglas apuntando a un set inexistente, y nft rechaza el ruleset COMPLETO: el
  // panel se quedaria sin poder aplicar ningun cambio de red hasta que alguien
  // lo volviera a habilitar.
  const hasNat = natBridges.length > 0 || natVms.length > 0
  const hasVpn = Boolean(vpnCidr)

  const forwardsByVm = new Map()
  for (const pf of portForwards) {
    if (!forwardsByVm.has(pf.vm_id)) forwardsByVm.set(pf.vm_id, [])
    forwardsByVm.get(pf.vm_id).push(pf)
  }

  const lines = []

  // `add` + `delete` + definicion completa, y NO `add` + `flush`.
  //
  // `add table` es idempotente y existe solo para que el `delete` de la linea
  // siguiente no falle cuando la tabla todavia no esta. El `delete` es el que
  // importa: **`flush table` vacia las cadenas pero NO borra los sets**. Un set
  // que deja de emitirse sobrevive con sus elementos, y uno que se vuelve a
  // emitir CONSERVA los viejos y les suma los nuevos.
  //
  // Con un unico set siempre presente eso no se notaba. Con un set que aparece y
  // desaparece por VM si, y de la peor manera: al borrar una red VPN su subred
  // quedaba dentro de `origenes_vm<N>` para siempre. Como el allocator reparte el
  // primer bloque libre, esa misma subred se le asigna despues a la red de OTRO
  // usuario -- cuyos peers pasarian a estar habilitados contra esa VM.
  // Comprobado en el host: tras borrar una red, el set seguia conteniendo su /28,
  // y al crear otra quedaban los dos.
  //
  // Los tres comandos viajan en el mismo archivo, o sea en UNA transaccion de
  // nftables: no hay instante en que la tabla no exista.
  lines.push(`add table inet ${tableName}`)
  lines.push(`delete table inet ${tableName}`)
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
  function declararSet (nombre, comentario, elementos) {
    lines.push(`    set ${nombre} {`)
    lines.push('        type ipv4_addr')
    lines.push('        flags interval')
    lines.push(`        comment "${comentario}"`)
    // Sin elementos se omite la linea entera: `elements = { }` no parsea.
    if (elementos.length) lines.push(`        elements = { ${elementos.join(', ')} }`)
    lines.push('    }')
  }

  if (hasNat || hasVpn) {
    declararSet('internos', 'destinos que cuentan como red interna (no salen por el tunel)', internalNets)
  }

  // Un set por VM, con los origenes en los que ESA VM confia. Es lo que acota el
  // alcance en las dos direcciones: el integrante de una VPN no llega a la VM de
  // otro usuario (su subred no esta en ese set) ni a una VM propia que su red no
  // autoriza, y la VM de un cliente no llega a la de otro (van las `/32` de las
  // maquinas del dueno, no la subred entera del bridge).
  //
  // Una VM sin origenes de confianza no declara set ni regla de accept: solo
  // recibe lo que tenga publicado.
  for (const [vmId, elementos] of origenesPorVm) {
    declararSet(`origenes_vm${vmId}`, `origenes de confianza de la VM ${vmId}`, elementos)
  }

  lines.push('    chain prerouting {')
  lines.push('        type nat hook prerouting priority dstnat; policy accept;')
  // Una VM con IP dedicada ya recibe el trafico por ruteo directo: el DNAT solo
  // hace falta cuando hay que TRADUCIR el puerto. Con publico == privado no hay
  // nada que traducir, y emitirlo igual meteria a la conexion en el camino de
  // NAT sin ganar nada -- justo lo que no se quiere para los servicios legacy
  // (correo, HTTPS) que se registran con su puerto real.
  for (const v of legacyVms) {
    for (const pf of (forwardsByVm.get(v.id) || [])) {
      if (pf.public_port === pf.private_port) continue
      lines.push(`        ip daddr ${v.ip_address} ${pf.protocol} dport ${pf.public_port} dnat to ${v.ip_address}:${pf.private_port} comment "vm:${v.id}"`)
    }
  }

  // Modelo nuevo: la publica es del HOST y el huesped ni se entera. Cada puerto
  // publicado se traduce a la privada, SIEMPRE -- aca no aplica el atajo de
  // "publico == privado no necesita DNAT", porque la traduccion que hace falta
  // no es de puerto sino de direccion.
  for (const v of natVmsConPublica) {
    for (const pf of (forwardsByVm.get(v.id) || [])) {
      lines.push(`        ip daddr ${v.ip_address} ${pf.protocol} dport ${pf.public_port} dnat to ${v.private_ip}:${pf.private_port} comment "vm:${v.id} publicado"`)
    }
  }
  lines.push('    }')

  lines.push('    chain postrouting {')
  lines.push('        type nat hook postrouting priority srcnat; policy accept;')

  // El SNAT por VM va ANTES del SNAT del bridge: `snat` es terminal, gana el
  // primero que matchea. Sin esto, una VM con IP publica saldria a internet con
  // la IP compartida del bridge, y para un servidor de correo eso significa que
  // el SPF y el rDNS dejan de cerrar: el mensaje no rebota, se va a spam.
  //
  // Es la otra mitad del NAT 1:1 -- entra por su publica y sale por su publica.
  for (const v of natVmsConPublica) {
    lines.push(`        ip saddr ${v.private_ip} oifname "wg0" snat to ${v.ip_address} comment "vm:${v.id} salida 1:1"`)
  }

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

  // --- Corte TOTAL: la IP publica de cualquier VM ----------------------------
  // Regla de negocio: deshabilitar internet tiene que dejar a la IP PUBLICA sin
  // conectividad ninguna, en los dos sentidos. La privada es otra cosa y se
  // trata mas abajo: ahi solo sobrevive lo ENTRANTE.
  //
  // Van ANTES del accept de established a proposito: si fueran despues, las
  // conexiones ya abiertas lo esquivarian y el bloqueo no se notaria.
  //
  // `counter` no cambia el comportamiento, pero es la unica forma de comprobar
  // desde el host que el bloqueo esta actuando: sin el, un toggle que funciona
  // y uno que no se ven identicos.
  for (const v of legacyVms) {
    if (!v.internet_egress) {
      lines.push(`        ip saddr ${v.ip_address} counter drop comment "vm:${v.id} egress-disabled (saliente)"`)
      lines.push(`        ip daddr ${v.ip_address} counter drop comment "vm:${v.id} egress-disabled (entrante)"`)
    }
  }

  // Las VMs NAT CON publica quedaban afuera del corte: su parte saliente moria
  // con la regla de mas abajo, pero lo que ENTRABA por la publica seguia
  // llegando, o sea que la IP publica no perdia conectividad del todo.
  //
  // Se matchea por `ct original ip daddr` y no por `ip daddr` porque la cadena
  // `forward` corre DESPUES del DNAT: cuando el paquete llega aca su destino ya
  // es la privada. Es el mismo motivo por el que los puertos publicados se
  // matchean con `ct original proto-dst`. Como el tuple original define al FLUJO
  // y no al paquete, una sola linea alcanza los dos sentidos.
  for (const v of natVms) {
    if (!v.internet_egress && v.ip_address) {
      lines.push(`        ct original ip daddr ${v.ip_address} counter drop comment "vm:${v.id} egress-disabled (publica)"`)
    }
  }

  // --- Cortes TOTALES de la VPN ----------------------------------------------
  // Los dos van ANTES del accept de established, por el mismo motivo que el
  // bloque de arriba: son garantias, no filtros de conexiones nuevas. Puestos
  // despues, cualquier flujo ya abierto las esquivaria y la garantia valdria
  // "salvo lo que ya estaba andando", que no es una garantia.
  if (hasVpn) {
    // 1. Los integrantes no se ven entre si, ni siquiera dentro de la misma red.
    //    Una sola linea cubre los dos casos -- mismo grupo y grupos distintos --
    //    porque ningun peer tiene por que alcanzar a otro. El kernel de
    //    WireGuard ya impide que un peer USE la direccion de otro (cryptokey
    //    routing, `allowed-ips` con su /32); esto impide que la alcance.
    lines.push(`        ip saddr ${vpnCidr} ip daddr ${vpnCidr} counter drop comment "vpn: integrantes aislados"`)

    // 2. La VPN no da salida a internet: es un tunel partido, solo para llegar a
    //    las VMs. No alcanza con no poner el SNAT -- sin esta linea, el dia que
    //    alguien agregue una regla de NAT para otra cosa, la VPN se convierte en
    //    un proxy abierto sin que nadie lo haya decidido.
    lines.push(`        ip saddr ${vpnCidr} ip daddr != @internos counter drop comment "vpn: sin salida a internet"`)
  }

  lines.push('        ct state established,related accept')

  // --- VMs SIN IP publica (NAT compartida) -----------------------------------
  //
  // Una VM NAT es INALCANZABLE desde internet, sin excepcion: no se emite ni un
  // solo DNAT desde la IP compartida hacia una IP privada. Lo que sigue no es un
  // firewall de borde sino uno ESTE-OESTE: define que puertos suyos alcanzan los
  // ORIGENES INTERNOS -- las otras VMs del bridge, y los peers de las redes VPN
  // QUE LA TENGAN AUTORIZADA. Esa segunda parte es la que obliga a un set por VM
  // (`origenes_vm<N>`) en vez del `@internos` unico de antes: ver el bloque de
  // sets arriba.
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

  // Corte de egress del lado PRIVADO: solo saliente.
  //
  // Regla de negocio: con internet deshabilitado, la red privada conserva
  // UNICAMENTE la conectividad entrante. La VM se sigue pudiendo alcanzar desde
  // los origenes de confianza de su dueño -- que es lo que permite entrar a
  // arreglarla -- pero no inicia nada, ni siquiera contra sus vecinas.
  //
  // Antes esto llevaba `ip daddr != @internos`, o sea que la VM podia seguir
  // abriendo conexiones hacia las otras maquinas del dueño y hacia los peers de
  // la VPN. Quedo afuera a proposito: "solo entrante" no admite excepciones,
  // porque el caso en que se apaga el egress es justamente el de una VM en la
  // que ya no se confia.
  //
  // `ct state new` y no un drop a secas: las respuestas de la VM a lo que le
  // entro son `established` y tienen que seguir pasando, o "conectividad
  // entrante" no significaria nada. El corte de lo ya establecido lo hace
  // `dropEstablishedEgress` en networkEngine.setEgress.
  for (const v of natVms) {
    if (!v.internet_egress) {
      lines.push(`        ip saddr ${v.private_ip} ct state new counter drop comment "vm:${v.id} egress-disabled (saliente)"`)
    }
  }

  for (const v of natVms) {
    // 1. LA RED INTERNA VA ABIERTA, sin lista de puertos.
    //
    // Quien esta en `origenes_vm<N>` llego ahi porque el dueño lo puso: es otra
    // maquina suya, o un integrante de una red VPN que el autorizo contra ESTA
    // maquina. Pedirle ademas que enumere puertos es una segunda lista que dice
    // lo mismo y que se olvida de actualizar; y en una VM con IP publica ni
    // siquiera se puede expresar, porque una fila de `vm_port_forwards` abre el
    // puerto a internet y a la red interna a la vez.
    //
    // Lo que hace que esto NO sea "abrir la VM al barrio" es de que esta hecho
    // el set: las `/32` de las maquinas del dueño, nunca la subred del bridge.
    // `172.20.0.0/24` es una sola subred compartida por todos los clientes del
    // panel, asi que meterla ahi seria confiar en las VMs de desconocidos.
    if (origenesPorVm.has(String(v.id))) {
      lines.push(`        ip saddr @origenes_vm${v.id} ip daddr ${v.private_ip} ct state new counter accept comment "vm:${v.id} interno"`)
    }

    // 2. Lo publicado a internet, si tiene IP publica.
    //
    // `ct original proto-dst` y no `dport`: el DNAT de `prerouting` ya reescribio
    // el puerto cuando el paquete llega a esta cadena. Con `dport <publico>` no
    // matchearia nunca; con `dport <privado>` matchearia de mas y la ofuscacion
    // no serviria para nada. El tuple original de conntrack es lo unico que
    // distingue una conexion que entro por el puerto publicado de una que llego
    // al puerto real por otro camino.
    const byProtocol = new Map()
    for (const pf of (v.ip_address ? forwardsByVm.get(v.id) || [] : [])) {
      if (!byProtocol.has(pf.protocol)) byProtocol.set(pf.protocol, new Set())
      byProtocol.get(pf.protocol).add(pf.public_port)
    }
    for (const [protocol, ports] of byProtocol) {
      const list = [...ports].sort((a, b) => a - b).join(', ')
      lines.push(`        ip daddr ${v.private_ip} meta l4proto ${protocol} ct original proto-dst { ${list} } ct state new counter accept comment "vm:${v.id} publicados"`)
    }

    // 3. ICMP. Sin esta linea el drop de abajo se lleva el ping y se pierde la
    //    herramienta mas basica para saber si la maquina esta viva.
    lines.push(`        ip daddr ${v.private_ip} icmp type echo-request ct state new counter accept comment "vm:${v.id} icmp"`)

    // 4. Todo lo demas, no. Deliberadamente SIN `ip saddr`: cierra contra
    //    cualquier origen, incluido internet si algun dia alguien agrega un DNAT
    //    por error.
    lines.push(`        ip daddr ${v.private_ip} ct state new counter drop comment "vm:${v.id} default-deny"`)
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
    for (const v of legacyVms) {
      // Acceso interno desde las redes VPN QUE TENGAN AUTORIZADA ESTA VM. Va
      // antes de las reglas de puertos porque no es un puerto mas: es acceso
      // completo a la maquina, que es lo que hace util entrar por el tunel en vez
      // de por internet -- llegar al servicio sin publicarlo y sin pasar por el
      // puerto ofuscado.
      //
      // Solo se emite si alguna red la autoriza, y el set lleva UNICAMENTE las
      // subredes VPN: ver el comentario de `origenesPorVm` arriba.
      //
      // Una VM con el egress deshabilitado igual queda afuera: su corte TOTAL
      // esta mas arriba, antes del accept de established, y descarta tambien lo
      // entrante. Es deliberado -- "aislada" significa aislada.
      if (origenesPorVm.has(String(v.id))) {
        lines.push(`        ip saddr @origenes_vm${v.id} ip daddr ${v.ip_address} ct state new counter accept comment "vm:${v.id} vpn (interno)"`)
      }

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
