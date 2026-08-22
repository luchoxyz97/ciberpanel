'use strict'

/**
 * Generacion pura (sin I/O) del ruleset nftables del ciber, en una tabla propia
 * (`inet <nftTableName>`) separada de `ip filter`/`ip mangle` -- gestionadas por
 * iptables-nft -- para poder regenerarla completa sin tocar reglas ajenas.
 *
 * ------------------------------------------------------------------------
 * UNA SOLA POLITICA, Y POR ESO EL RULESET NO CRECE
 * ------------------------------------------------------------------------
 *
 * Una PC del ciber tiene exactamente dos permisos: **salir a internet** y
 * **hablar con nadie mas**. No hay puertos publicados, no hay IP dedicada, no
 * hay redes privadas ni VPN, y por lo tanto no hay ninguna excepcion que
 * expresar por maquina.
 *
 * La consecuencia practica vale mas que la simplificacion: **este ruleset no
 * depende de cuantas VMs hay**. Cuarenta sesiones concurrentes generan las
 * mismas seis reglas que una. El generador del panel de hosting emitia tres o
 * cuatro reglas y un set por VM, asi que el ruleset crecia con los clientes y el
 * costo de aplicarlo tambien -- y un set fantasma reabria acceso.
 *
 * Por eso `buildRulesetText` recibe los BRIDGES y no las VMs: no hay ningun dato
 * de una maquina que pueda cambiar una regla. Si alguna vez hace falta pasarle
 * las VMs, conviene desconfiar del cambio antes que del argumento.
 *
 * ------------------------------------------------------------------------
 * EL AISLAMIENTO ES DE DOS CAPAS, Y NINGUNA SOBRA
 * ------------------------------------------------------------------------
 *
 * El `drop` de bridge a bridge que se emite aca es la SEGUNDA capa. La primera
 * es `<port isolated='yes'/>` en el XML del dominio (ver `libvirtXml`), y es la
 * que de verdad actua: sin ella el trafico entre dos VMs del mismo bridge se
 * resuelve dentro del switch virtual y **nunca pasa por el hook `forward`**, asi
 * que esta regla no lo ve. Con ella, esta regla no llega a contar un paquete.
 *
 * Un contador en cero aca no significa que sobre: significa que la primera capa
 * esta puesta. Quien vigila que lo siga estando es `networkEngine.auditIsolation`.
 *
 * ------------------------------------------------------------------------
 * LA MARCA NO ES OPCIONAL SI LA SALIDA ES UN TUNEL
 * ------------------------------------------------------------------------
 *
 * `premark` existe porque en este host la salida a internet no es la ruta por
 * defecto: hay una regla `fwmark 1 -> tabla 100` y ahi vive `default dev wg0`.
 * Sin la marca, el trafico de las VMs toma la tabla `main`, sale por la NIC de
 * la casa y no llega a ningun lado -- con el masquerade puesto y todo, que es lo
 * que hace que el sintoma se lea como "el NAT no anda".
 *
 * Se emite solo si el perfil declara `usaRuteoPorMarca`. Con salida directa
 * sobra, y una marca de mas rutea por una tabla que no existe.
 *
 * ------------------------------------------------------------------------
 * Y SI LA SALIDA ES UN TUNEL, `masquerade` TAMPOCO ALCANZA
 * ------------------------------------------------------------------------
 *
 * `masquerade` toma la direccion de la interfaz de salida. Cuando esa interfaz
 * es la NIC de la casa eso es exactamente lo que se quiere. Cuando es un tunel
 * no: la direccion de `wg0` es la punta de un /30 privado -- en este host,
 * 10.0.0.2 --, y el proveedor del otro lado rutea de vuelta las publicas que
 * asigno y NADA MAS. El trafico sale y muere alla.
 *
 * Es la falla mas cara de leer que tiene esta tabla, porque todo lo demas se ve
 * sano: el huesped tiene IP, ruta por defecto y llega a pinguear al bridge, las
 * reglas de forward cuentan paquetes, el masquerade cuenta flujos. La unica
 * senal es que en conntrack TODOS los flujos figuran `[UNREPLIED]` traducidos a
 * una direccion privada. Paso el 2026-08-22 con `win10` y `win11`, y mando a
 * buscar el problema adentro de Windows, que era el unico lado sano.
 *
 * De ahi `nat_gateway_ip`: la direccion con la que sale el ciber, cuando no
 * puede ser la de la interfaz. Vacia -> `masquerade`, que es lo correcto con
 * salida directa. Va en la fila del bridge y no en el .env por el mismo motivo
 * que `uses_mark_routing`: es topologia del host, y cambiarla no puede pedir un
 * despliegue.
 */

/**
 * Rango `[primera, ultima]` de una IP o un CIDR IPv4, como enteros sin signo.
 *
 * `>>> 0` en las dos puntas y no solo al final: `&` y `<<` operan sobre int32
 * CON SIGNO, asi que cualquier red con el primer octeto >= 128 -- las 172.16/12
 * y 192.168/16 de RFC1918 incluidas -- sale negativa y las comparaciones dan al
 * reves. Es el mismo pisoton que ya se pago una vez en `privateIpAllocator`.
 */
function rangoDe (elemento) {
  const [ip, prefixStr] = String(elemento).split('/')
  const octetos = ip.split('.')
  if (octetos.length !== 4) return null
  const base = octetos.reduce((acc, o) => ((acc << 8) + Number(o)) >>> 0, 0) >>> 0
  const prefix = prefixStr === undefined ? 32 : Number(prefixStr)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return null
  const hostBits = 32 - prefix
  const red = (hostBits === 32 ? 0 : (base & (~0 << hostBits))) >>> 0
  const ultima = (red + 2 ** hostBits - 1) >>> 0
  return [red, ultima]
}

/**
 * Con que direccion sale a internet el trafico de un bridge.
 *
 * `snat to <la declarada>` si el bridge tiene una; `masquerade` si no. El porque
 * esta en la cabecera del modulo.
 *
 * Se valida con `rangoDe` y no se confia en la columna: `snat to cualquier-cosa`
 * no llega a aplicarse -- `nft -f` rechaza el archivo entero-- y eso dejaria al
 * host con el ruleset ANTERIOR y sin ninguna pista de por que. Una direccion
 * ilegible degrada a `masquerade`, que es el comportamiento que ya habia.
 */
function salidaDe (bridge) {
  const ip = bridge.nat_gateway_ip
  // Una sola direccion, sin prefijo: `rangoDe` acepta CIDR y `snat to 1.2.3.0/24`
  // no es sintaxis valida de nft.
  const valida = typeof ip === 'string' && !ip.includes('/') && Boolean(rangoDe(ip))
  return valida ? `snat to ${ip}` : 'masquerade'
}

/**
 * @param {string} tableName Nombre de la tabla propia. **No puede coincidir con
 *   la de ningun otro panel en el mismo host**: `nftApply` hace `delete table` y
 *   redefine, asi que dos paneles con el mismo nombre se borran las reglas entre
 *   si. Ver el primer commit de este repo.
 * @param {object[]} bridges Filas de `network_bridges`. Solo se miran las de
 *   modo `nat_shared` con `subnet_cidr`: un bridge sin subred no puede tener
 *   masquerade, y emitirlo igual daria una regla que NATea todo lo que pase.
 * @param {object} perfil Perfil de red resuelto (`networkSettings.perfilDesde`).
 */
function buildRulesetText ({ tableName, bridges = [], perfil = {} }) {
  const natBridges = bridges.filter((b) => b.mode === 'nat_shared' && b.enabled && b.subnet_cidr && rangoDe(b.subnet_cidr))
  const lines = []

  // `add` + `delete` + definicion completa, y NO `add` + `flush`.
  //
  // `flush table` vacia las cadenas pero **no borra los sets ni las cadenas que
  // dejaron de generarse**. En el panel de hosting eso era una falla de
  // seguridad concreta -- un set fantasma seguia autorizando origenes --; aca ya
  // no hay sets, pero el argumento vale igual para las cadenas: renombrar un
  // bridge dejaria viva la cadena vieja aplicandose a nadie, o peor, a algo.
  //
  // El `add` de la primera linea existe para que el `delete` no falle en un host
  // donde la tabla todavia no existe.
  lines.push(`table inet ${tableName}`)
  lines.push(`delete table inet ${tableName}`)
  lines.push('')
  lines.push(`table inet ${tableName} {`)

  // ---------------------------------------------------------------- postrouting
  lines.push('    chain postrouting {')
  lines.push('        type nat hook postrouting priority srcnat; policy accept;')
  for (const b of natBridges) {
    // `masquerade` mientras la direccion de salida sea la de la interfaz, y
    // `snat to <la declarada>` cuando no lo es -- el caso del tunel, donde la
    // interfaz tiene una privada que nadie rutea de vuelta. Ver `salidaDe` y la
    // cabecera del modulo.
    //
    // `oifname != <bridge>` en vez de nombrar la interfaz de salida: asi la
    // regla vale igual si la salida es la NIC, un tunel o lo que venga despues.
    lines.push(`        ip saddr ${b.subnet_cidr} oifname != "${b.name}" counter ${salidaDe(b)} comment "${b.name}: salida a internet"`)
  }
  lines.push('    }')
  lines.push('')

  // ---------------------------------------------------------------- premark
  if (perfil.usaRuteoPorMarca) {
    lines.push('    chain premark {')
    lines.push('        type filter hook prerouting priority mangle; policy accept;')
    for (const b of natBridges) {
      // `ip daddr != <subred>` para no marcar lo que va al gateway del propio
      // host: eso tiene que resolverse por la tabla `main`. Marcarlo lo mandaria
      // por el tunel, que es una forma silenciosa de que la VM pierda el DHCP,
      // el DNS del host y cualquier cosa que viva en el bridge.
      lines.push(`        iifname "${b.name}" ip daddr != ${b.subnet_cidr} counter meta mark set 0x00000001 comment "${b.name}: salida por el tunel"`)
    }
    lines.push('    }')
    lines.push('')
  }

  // ---------------------------------------------------------------- forward
  lines.push('    chain forward {')
  // `filter + 10` y no `filter`: deja lugar a que otra cosa se adelante sin
  // tener que reordenar esta. Es el mismo numero que usaba el panel.
  lines.push('        type filter hook forward priority filter + 10; policy accept;')
  // Lo invalido primero y siempre: un paquete que conntrack no puede ubicar no
  // deberia poder elegir por que rama sigue.
  lines.push('        ct state invalid counter drop comment "invalid"')
  lines.push('        ct state established,related accept')
  for (const b of natBridges) {
    // El orden de estas tres importa y no es intercambiable:
    //
    //  1. PC contra PC: `drop` ANTES del accept de salida, o el segundo se lo
    //     comeria. Es la segunda capa del aislamiento (ver la cabecera).
    //  2. Salida a internet: todo lo que la VM inicia hacia afuera.
    //  3. Nada entra sin invitacion: lo que no sea respuesta de algo que la VM
    //     pidio -- y eso ya paso por `established,related` -- se descarta. Es lo
    //     que hace que no exista forma de alcanzar una sesion desde afuera.
    lines.push(`        iifname "${b.name}" oifname "${b.name}" counter drop comment "${b.name}: una PC no alcanza a otra"`)
    lines.push(`        iifname "${b.name}" counter accept comment "${b.name}: salida a internet"`)
    lines.push(`        oifname "${b.name}" ct state new counter drop comment "${b.name}: nada entra sin invitacion"`)
  }
  lines.push('    }')
  lines.push('}')
  lines.push('')

  return lines.join('\n')
}

module.exports = { buildRulesetText, rangoDe, salidaDe }
