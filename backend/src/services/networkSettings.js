'use strict'

const db = require('../db/knex')
const config = require('../config')
const { ApiError } = require('../utils/errors')

/**
 * Fila unica de configuracion global de red: el modo de operacion del panel, y
 * la puerta de la oferta de IP publica dedicada.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO VA ADENTRO DE trialAccounts.assertPuedeTomarIpPublica
 * ------------------------------------------------------------------------
 *
 * Las dos funciones frenan lo mismo, pero contestan preguntas distintas:
 *
 *   trialAccounts  ->  "¿esta CUENTA puede tomar una publica?"  (es del usuario)
 *   esta de aca    ->  "¿el PANEL esta ofreciendo alguna?"      (es del operador)
 *
 * Fusionarlas produciria el mensaje equivocado: le diria "tu cuenta todavia no
 * compro creditos" a un cliente que pago, cuando lo que pasa es que el operador
 * se quedo sin direcciones. Ese usuario se pondria a comprar creditos para
 * desbloquear algo que no se desbloquea comprando. Ademas obligaria a
 * `trialAccounts` -- que hoy solo sabe de `users`-- a conocer la configuracion
 * de red.
 *
 * Por eso son dos asserts hermanos, y en los dos choke points se llama primero a
 * este: cuando los dos motivos aplican, el que no depende del usuario es el que
 * hay que contarle, porque es el unico que explica la espera.
 */

const MODO_PROVEEDOR = 'provider'
const MODO_LABORATORIO = 'homelab'
const MODOS = [MODO_PROVEEDOR, MODO_LABORATORIO]

/**
 * La interfaz de salida del modo proveedor.
 *
 * Estaba escrita a mano dentro de `nftGenerator` (dos `oifname "wg0"`). Sigue
 * siendo el valor por defecto y no una constante suelta: es el comportamiento
 * que hay que conservar en toda instalacion que ya existe, y lo unico que cambia
 * es que ahora se puede pisar desde el panel sin editar codigo.
 */
const UPLINK_POR_DEFECTO_PROVEEDOR = 'wg0'

/**
 * Puertos del host que el panel nunca entrega en modo laboratorio.
 *
 * Solo hacen falta ahi. En proveedor cada VM publica sobre SU PROPIA /32 del
 * pool y el DNAT esta acotado por `ip daddr`, asi que un forward al 443 de una
 * VM no se lo saca a nadie -- por eso el piso de puerto es 1 y no 1024 (ver
 * `config.network.publicPortMin`). En laboratorio TODAS las VMs publican sobre
 * la MISMA direccion, la del host en la LAN, asi que un forward al 443 se lo
 * roba a nginx y el panel deja de cargar.
 *
 * Salen de la configuracion viva y no de una lista fija: el puerto de la API y
 * el UDP de la VPN son configurables, y una lista escrita a mano se
 * desincronizaria en silencio -- justo el tipo de error que se paga con el
 * panel caido y sin forma de entrar a arreglarlo.
 */
function puertosDelPanel () {
  return [
    // SSH del host. Es el ultimo camino de entrada cuando el panel no responde.
    22,
    // nginx: el panel y la API.
    80,
    443,
    // El backend, que puede estar en cualquier puerto.
    Number(config.server.port),
    // El UDP de WireGuard. Colisiona de verdad: el sorteo de puertos ofuscados
    // trabaja en el mismo rango alto.
    Number(config.network.vpn.listenPort)
  ].filter((p) => Number.isInteger(p) && p > 0)
}

const SETTINGS_TTL_MS = 60_000
let settingsCache = null

async function getSettings (trx = db) {
  if (trx !== db) {
    const row = await trx('network_settings').where({ id: 1 }).first()
    if (!row) throw new Error('Falta la fila 1 de network_settings (¿corrio la migracion?)')
    return row
  }

  if (settingsCache && settingsCache.expiresAt > Date.now()) return settingsCache.row

  const row = await db('network_settings').where({ id: 1 }).first()
  if (!row) throw new Error('Falta la fila 1 de network_settings (¿corrio la migracion?)')
  settingsCache = { row, expiresAt: Date.now() + SETTINGS_TTL_MS }
  return row
}

/** La llaman `PUT /network/dedicated-ip` y `PUT /network/mode` para que el cambio rija en el acto. */
function invalidateSettings () {
  settingsCache = null
}

/** `"192.168.1.0/24, 10.0.0.0/8"` -> `['192.168.1.0/24', '10.0.0.0/8']`. */
function listaDeTexto (texto) {
  return String(texto || '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * TODO lo que el resto del backend necesita saber de la topologia, derivado de
 * la fila de ajustes en un solo lugar.
 *
 * Es a proposito que nadie mas lea `operation_mode` para decidir: cada lector
 * que interprete el modo por su cuenta es una regla de negocio duplicada, y la
 * copia que se olvida de un caso no falla -- genera un firewall que no dice lo
 * que la pantalla muestra. `nftGenerator`, `networkEngine`, `wgConfig` y las
 * rutas piden este objeto y usan sus campos ya resueltos.
 *
 * Los defaults resuelven a valor de PROVEEDOR cuando la columna esta en NULL,
 * que es como quedan las instalaciones existentes tras la migracion.
 */
function perfilDesde (s) {
  // Sin fila se contesta el perfil de PROVEEDOR, que es el comportamiento
  // historico. `loadState` la lee con un `.first()` que puede volver vacio en
  // una base a medio migrar, y ahi reventar seria peor que responder el default:
  // el motor de red se quedaria sin poder aplicar ni una regla.
  s = s || {}
  const laboratorio = s.operation_mode === MODO_LABORATORIO

  return {
    mode: laboratorio ? MODO_LABORATORIO : MODO_PROVEEDOR,
    laboratorio,

    uplinkInterface: s.uplink_interface || (laboratorio ? null : UPLINK_POR_DEFECTO_PROVEEDOR),

    // Solo significa algo en laboratorio. En proveedor se devuelve null aunque
    // la columna tenga texto: la direccion de publicacion de una VM es su propia
    // /32 del pool, y dejar filtrar un valor viejo aca haria que el ruleset
    // publicara todo sobre una direccion que no le corresponde a nadie.
    publishAddress: laboratorio ? (s.publish_address || null) : null,

    /**
     * Con que direccion se llega DESDE INTERNET. Opcional, y puede ser un
     * nombre.
     *
     * Es el par de `publishAddress` y no su reemplazo: aquella es donde el
     * FIREWALL recibe -- una IPv4 literal, porque va cruda adentro de un
     * `ip daddr` -- y esta es lo que el panel le DICE a una persona. En una casa
     * las dos son distintas: se recibe en `192.168.15.2` y se llega desde afuera
     * por `casa.duckdns.org`, si el operador reenvio el puerto en su router.
     *
     * `null` -- el default -- deja al panel anunciando la de la LAN, que es lo
     * que hacia antes de que esta columna existiera.
     */
    publicHostname: laboratorio ? (s.public_hostname || null) : null,

    // Idem: en proveedor la lista no se aplica. Confiar en una subred entera
    // significa "todo el que este ahi llega a TODAS las VMs de TODOS los
    // clientes", que es exactamente lo que el modelo por dueño (`origenes_vm<N>`
    // con /32) existe para impedir. En un laboratorio de una sola persona es un
    // atajo razonable; en un proveedor es un agujero.
    trustedCidrs: laboratorio ? listaDeTexto(s.trusted_cidrs) : [],

    // 65535 en laboratorio: el techo de 35565 es un limite de LA RED del
    // proveedor (por encima de eso nada llega a este host), no una preferencia
    // del panel. Sin esa red, no existe.
    publicPortMax: Number(s.public_port_max) || (laboratorio ? 65535 : config.network.publicPortMax),

    // Los del panel siempre, mas los que sepa el dueño del host. Vacio en
    // proveedor: ahi no hay direccion compartida donde chocar.
    reservedHostPorts: laboratorio
      ? [...new Set([...puertosDelPanel(), ...listaDeTexto(s.reserved_host_ports).map(Number)])]
        .filter((p) => Number.isInteger(p) && p > 0 && p < 65536)
        .sort((a, b) => a - b)
      : [],

    vpnEndpointHost: s.vpn_endpoint_host || config.network.vpn.endpointHost,
    // 1420 en laboratorio: los 1340 del `.env` son 1400 (MTU de wg0) - 60, y sin
    // wg0 debajo el tunel del cliente viaja sobre una Ethernet de 1500.
    vpnMtu: Number(s.vpn_mtu) || (laboratorio ? 1420 : config.network.vpn.mtu),

    /**
     * Si el panel ofrece direcciones propias por VM.
     *
     * Ya NO depende del modo. Antes decia `!laboratorio && ...`, porque se
     * daba por sentado que en una casa no hay direcciones que repartir. Si las
     * hay: las de la propia LAN. El operador reserva un rango fuera del DHCP de
     * su router, lo carga al pool y cada VM puede tener su `192.168.15.50`.
     *
     * Lo que cambia entre modos no es SI hay direcciones sino de donde salen y
     * como las publica el host -- ruta /32 hacia `wanip` en proveedor,
     * direccion local en la NIC de la LAN en laboratorio (ver `hostRoute`) --,
     * y eso lo resuelve `routes/ipPool.js`. Aca la respuesta es la misma: la da
     * el interruptor `dedicated_ip_enabled`, en los dos modos.
     */
    ofrecePublicas: Boolean(s.dedicated_ip_enabled),

    // Ruteo por marca (`fwmark 1` -> tabla 100 -> wg0). Es la mitad del modelo
    // del proveedor y no existe en un host con una sola ruta por defecto: marcar
    // ahi mandaria el trafico a una tabla vacia.
    usaRuteoPorMarca: !laboratorio,

    // Con la direccion de salida repartida por DHCP no hay un SNAT fijo posible.
    usaMasquerade: laboratorio
  }
}

/** El perfil, leyendo la fila (con cache cuando no hay transaccion). */
async function getPerfilDeRed (trx = db) {
  return perfilDesde(await getSettings(trx))
}

/**
 * Frena la ENTREGA de direcciones nuevas cuando el panel no esta ofreciendo.
 *
 * Vale en los DOS modos. Hasta el 2026-08-13 rechazaba el laboratorio de plano,
 * con un mensaje que decia que ese panel no administra direcciones en absoluto;
 * hoy si lo hace -- con las de la propia LAN -- y el unico interruptor que
 * queda es `dedicated_ip_enabled`.
 *
 * No mira las VMs que ya tienen una: apagar el interruptor -- o alternar de
 * modo-- no le saca la IP a nadie. Tampoco lo llama `reassignIp`: mover una VM
 * que ya tiene direccion propia a otra del pool no es ganar una nueva, y
 * bloquearlo dejaria al operador sin poder reacomodar el pool justo cuando mas
 * lo necesita.
 */
async function assertPuedeOfrecerIpPublica (trx = db) {
  const perfil = perfilDesde(await getSettings(trx))
  if (perfil.ofrecePublicas) return true
  throw ApiError.badRequestKey('errors.vm.publicIpOfferingDisabled')
}

/*
 * Aca vivia `assertPoolAdministrable`, que frenaba el pool entero en modo
 * laboratorio. Su motivo era que el efecto secundario del alta -- una ruta /32
 * hacia el bridge `wanip`-- no tiene sentido en una casa. El motivo era cierto y
 * la conclusion no: lo que no aplica es esa OPERACION, no la idea de que una VM
 * tenga direccion propia. En laboratorio el host TOMA la direccion en su NIC de
 * la LAN para responder el ARP (`hostRoute.addLocalAddress`), y `routes/ipPool`
 * elige cual de las dos hacer segun el modo.
 *
 * Se borro en vez de dejarla devolviendo `true`: una funcion que se llama
 * "assert" y no comprueba nada es peor que no tenerla -- se lee como una puerta
 * cerrada en cada sitio que la llama.
 */

module.exports = {
  MODO_PROVEEDOR,
  MODO_LABORATORIO,
  MODOS,
  UPLINK_POR_DEFECTO_PROVEEDOR,
  puertosDelPanel,
  getSettings,
  getPerfilDeRed,
  perfilDesde,
  listaDeTexto,
  invalidateSettings,
  assertPuedeOfrecerIpPublica
}
