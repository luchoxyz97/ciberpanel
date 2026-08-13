'use strict'

/**
 * Modo de operacion del panel: PROVEEDOR o LABORATORIO.
 *
 * Hasta hoy el panel daba por sentada una sola topologia -- la de este host: un
 * tunel WireGuard (`wg0`) por el que llegan 17 IPv4 publicas, un bridge `wanip`
 * con rutas /32, ruteo por marca (`fwmark 1` -> tabla 100) y un techo de puerto
 * impuesto por esa red. Nada de eso existe en un hipervisor comun de casa, y sin
 * embargo el resto del producto -- planes, creditos, plantillas, consolas, VPN,
 * soporte, presupuestos-- funciona igual de bien ahi.
 *
 * Este flag es lo que separa las dos cosas. En `homelab`:
 *
 *   - NO HAY POOL DE IPs PUBLICAS. Ninguna. No es que se acabaron ni que el
 *     operador apago la oferta: en esa topologia la direccion publica es la del
 *     router de la casa, es una sola, y suele ser dinamica. Toda VM vive en NAT
 *     puro con su privada fija.
 *   - Publicar un puerto es publicarlo en la IP PRIVADA DEL HOST en la LAN
 *     (`publish_address`), no en una /32 del pool. Se llega desde la casa, y
 *     desde internet solo si el operador reenvia ese puerto en SU router --
 *     decision suya, fuera del panel.
 *   - La salida a internet de las VMs es `masquerade` por `uplink_interface`, no
 *     un SNAT hacia una publica conocida. Es lo unico correcto cuando la
 *     direccion de salida la reparte el proveedor por DHCP y cambia sola.
 *   - No hay ruteo por marca: el host tiene una unica ruta por defecto, la del
 *     router de la casa.
 *
 * ------------------------------------------------------------------------
 * POR QUE ARRANCA EN `provider`
 * ------------------------------------------------------------------------
 *
 * Mismo criterio que `dedicated_ip_enabled`: la instalacion que corre esta
 * migracion YA esta funcionando como proveedor, con clientes y VMs con IP
 * publica. Desplegar no puede cambiarle el comportamiento a nadie. Pasar a
 * laboratorio es siempre una decision explicita, y el panel la exige completa
 * (interfaz de salida y direccion de publicacion) antes de aceptarla.
 *
 * ------------------------------------------------------------------------
 * POR QUE ESTAS COLUMNAS Y NO VARIABLES DE ENTORNO
 * ------------------------------------------------------------------------
 *
 * Todas tienen hoy un equivalente en `.env` (`VPN_ENDPOINT_HOST`, `VPN_MTU`,
 * `PUBLIC_PORT_MAX`, y el `wg0` que estaba directamente hardcodeado en
 * `nftGenerator`). El problema no es donde viven sino que ALTERNAR de modo
 * significa cambiarlas todas juntas y de forma coherente: un `.env` a medio
 * editar deja el panel diciendo que es un laboratorio mientras genera reglas de
 * proveedor. En la base son una sola fila, se cambian en una transaccion desde
 * el panel, y el codigo tiene un unico lugar donde preguntar (`getPerfilDeRed`).
 *
 * Todas son NULLABLE y NULL significa "lo que diga la configuracion / el
 * default del modo". Asi una instalacion existente no tiene que llenar nada, y
 * el `.env` sigue siendo la fuente para quien nunca toque el panel.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('network_settings', (t) => {
    t.enu('operation_mode', ['provider', 'homelab'], { useNative: false })
      .notNullable().defaultTo('provider')
    // Desde cuando rige el modo actual. Se muestra en la pantalla, igual que
    // `cutover_at` y `dedicated_ip_disabled_at`: quien vuelve al panel despues
    // de un mes tiene que poder distinguir un cambio de ayer de uno de antes.
    t.timestamp('operation_mode_changed_at').nullable()

    // Interfaz por la que el host sale a internet. NULL = `wg0`, que es lo que
    // estaba escrito a mano en `nftGenerator` y por lo tanto el comportamiento
    // que hay que conservar. En un laboratorio es la NIC de la LAN (`eno1`,
    // `enp3s0`, ...) y es OBLIGATORIA: sin ella el `masquerade` no tiene a que
    // acotarse y terminaria enmascarando tambien lo que va hacia los peers de
    // la VPN.
    t.string('uplink_interface', 32).nullable()

    // Direccion en la que se publican los puertos de las VMs. En proveedor no
    // se usa -- cada VM publica sobre SU /32 del pool -- y en laboratorio es la
    // IP del host en la LAN de la casa. Tiene que ser fija (reserva DHCP en el
    // router): si cambia, el DNAT queda apuntando a una direccion que el host ya
    // no tiene y los puertos publicados dejan de responder sin ningun sintoma
    // del lado del panel.
    t.string('publish_address', 45).nullable()

    // Redes que pueden alcanzar a las VMs directamente, sin pasar por un puerto
    // publicado. Lista separada por comas. Es el atajo del laboratorio: la LAN
    // de la casa (192.168.1.0/24) entra a las VMs como si fuera una red VPN.
    // Vacio = nadie, que es el default y el unico valor seguro en proveedor.
    t.string('trusted_cidrs', 255).nullable()

    // Techo de puerto publicable. En proveedor lo impone la red (35565: por
    // encima de eso el trafico no llega a este host), en un laboratorio no lo
    // impone nada y son los 65535 completos. NULL = el de la configuracion.
    t.integer('public_port_max').unsigned().nullable()

    // Puertos del HOST que el panel no debe entregarle a ninguna VM. Solo tiene
    // sentido en laboratorio: ahi todas las VMs publican sobre la MISMA
    // direccion, asi que un forward al 8096 se lo robaria al Jellyfin del
    // operador. El panel ya reserva solos los suyos (el de la API, el 22, el 80,
    // el 443 y el UDP de la VPN); esta lista es para los que solo conoce el
    // dueño del host.
    t.string('reserved_host_ports', 255).nullable()

    // A donde apuntan los `Endpoint` de los .conf de la VPN. NULL = el
    // `VPN_ENDPOINT_HOST` del `.env`. En un laboratorio suele ser un nombre de
    // DNS dinamico (`casa.duckdns.org`), que es justamente lo que no se puede
    // escribir en una variable de entorno una sola vez y olvidarse.
    t.string('vpn_endpoint_host', 190).nullable()

    // MTU de los .conf de la VPN. NULL = el del `.env` (1340, calculado para un
    // tunel que viaja adentro de wg0). Sin wg0 debajo el numero correcto es
    // 1420, y ponerlo mal no rompe: cuelga transferencias desde algunas redes y
    // no desde otras, que es el peor sintoma posible.
    t.integer('vpn_mtu').unsigned().nullable()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('network_settings', (t) => {
    t.dropColumn('vpn_mtu')
    t.dropColumn('vpn_endpoint_host')
    t.dropColumn('reserved_host_ports')
    t.dropColumn('public_port_max')
    t.dropColumn('trusted_cidrs')
    t.dropColumn('publish_address')
    t.dropColumn('uplink_interface')
    t.dropColumn('operation_mode_changed_at')
    t.dropColumn('operation_mode')
  })
}
