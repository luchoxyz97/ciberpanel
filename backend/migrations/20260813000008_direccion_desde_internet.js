'use strict'

/**
 * La direccion con la que se llega al panel DESDE INTERNET, en modo laboratorio.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON `publish_address`
 * ------------------------------------------------------------------------
 *
 * `publish_address` es la IP del host en la LAN de la casa, y TIENE que ser una
 * IPv4 literal: se interpola cruda en `ip daddr <dir> ... dnat to ...`
 * (`nftGenerator.js`), y nftables no sabe re-resolver un nombre. Un FQDN ahi es,
 * en el mejor caso, una IP congelada en el momento de aplicar; en el peor -- si
 * no resuelve -- un ruleset ENTERO invalido que `nftApply` no aplica y el panel
 * cree que aplico.
 *
 * Pero esa misma direccion es lo que el panel le MUESTRA al cliente: en la
 * informacion de conexion, en el archivo `.rdp`, en el correo de alta y en la
 * solapa de puertos. Y a alguien que no esta en tu casa, `192.168.15.2:34567` no
 * le sirve para nada.
 *
 * Entonces son dos datos distintos y hasta hoy habia uno solo:
 *
 *   publish_address   192.168.15.2        donde el firewall recibe   (IP, obligatoria)
 *   public_hostname   casa.duckdns.org    lo que se le dice a la gente (nombre o IP, opcional)
 *
 * ------------------------------------------------------------------------
 * NUNCA ENTRA AL RULESET
 * ------------------------------------------------------------------------
 *
 * Este campo es de EXHIBICION y nada mas. `nftGenerator` no lo recibe ni sabe
 * que existe, y hay un test que comprueba que el texto del ruleset no lo
 * contiene: es lo que impide que un refactor futuro lo meta en un `ip daddr` y
 * reintroduzca el problema de arriba.
 *
 * Que un nombre SI sirva para la VPN no es una contradiccion: ahi lo resuelve
 * WireGuard en el cliente, en cada handshake (`vpn_endpoint_host`, misma tabla).
 * La diferencia es quien resuelve, y cuando.
 *
 * ------------------------------------------------------------------------
 * EL PANEL NO MANTIENE EL REGISTRO
 * ------------------------------------------------------------------------
 *
 * Acepta un DDNS pero no es un cliente de DDNS: no guarda tokens ni escribe en
 * Cloudflare ni en DuckDNS. El registro lo actualiza lo que el operador ya use
 * -- su router, o el cliente que ya tenga corriendo. Lo unico que hace el panel
 * es decir, al guardar, a que direccion resuelve hoy, para que un nombre mal
 * tipeado se vea en el acto y no dentro de un mes.
 *
 * 190 y no 45 como `publish_address`: aquella es ancho de IPv6 textual, esta
 * tiene que entrar un FQDN. Es el mismo ancho que `vpn_endpoint_host`.
 *
 * NULL -- el valor de fabrica -- deja todo exactamente como estaba: el panel
 * sigue anunciando la direccion de la LAN, que es lo que hacia hasta hoy.
 */

exports.up = async function up (knex) {
  await knex.schema.alterTable('network_settings', (t) => {
    t.string('public_hostname', 190).nullable()
  })
}

exports.down = async function down (knex) {
  await knex.schema.alterTable('network_settings', (t) => {
    t.dropColumn('public_hostname')
  })
}
