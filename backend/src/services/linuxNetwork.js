'use strict'

/**
 * Reconciliacion de la configuracion de red de las VMs Linux.
 *
 * El gemelo de `windowsNetwork.js`, y existe por un motivo distinto: no porque
 * cloud-init falle, sino porque **cloud-init solo escribe la red en el primer
 * arranque**. Su `network-config` se cachea contra el `instance-id`, asi que
 * cambiarle la red a una VM ya creada no tiene forma de entrar por ahi -- salvo
 * inventandole un instance-id nuevo, que le haria reejecutar TODOS los modulos
 * por-instancia, contraseña incluida. Eso es mucho peor que el problema.
 *
 * El canal es el mismo que en Windows: el qemu-guest-agent sobre virtio-serial,
 * que funciona aunque la VM no tenga red -- que es exactamente el caso a
 * reparar, porque una VM que acaba de cambiar de bridge arranca con la
 * configuracion vieja y sin salida.
 *
 * Es idempotente: si la IP y la ruta por defecto ya estan puestas, no hace nada.
 * Y, como en Windows, PONE antes de SACAR: un script que muere a la mitad -- un
 * reinicio, un plazo agotado-- tiene que dejar la red como estaba, nunca peor.
 * El motivo largo esta en el encabezado de `windowsNetwork.js`.
 */

const guestAgent = require('./guestAgent')

/** Marca de la salida que leen `leerVeredicto` y los dos scripts. */
const VEREDICTO = /CIBERCP ip=([01]) gw=([01]) nh=(\S+)/

/**
 * La interfaz que lleva la red del panel. Comun a los dos scripts: el que aplica
 * y el que solo mira tienen que elegir LA MISMA, o el sondeo estaria verificando
 * una placa distinta de la que se configuro.
 */
const BLOQUE_INTERFAZ = `
IF=$(ip -o link show | awk -F': ' '$2 !~ /^(lo|docker|veth|br-)/ {print $2; exit}')
if [ -z "$IF" ]; then echo SIN-ADAPTADOR; exit 1; fi`.trim()

/**
 * Lo que el panel necesita saber del huesped, en una linea:
 * `CIBERCP ip=1 gw=0 nh=-`. Mismo formato que en Windows, y por el mismo motivo:
 * "la IP entro pero la ruta no" es un estado que hay que poder nombrar.
 */
function bloqueDeVerificacion ({ ipAddress, gatewayIp }) {
  return `
if ip -4 -o addr show dev "$IF" | grep -q " ${ipAddress}/"; then IPOK=1; else IPOK=0; fi
NH=$(ip -4 route show default 2>/dev/null | head -1 | sed -n 's/.* via \\([0-9.]*\\).*/\\1/p')
${gatewayIp
    ? `if [ "$NH" = "${gatewayIp}" ]; then GWOK=1; else GWOK=0; fi`
    : 'GWOK=1'}
echo "CIBERCP ip=$IPOK gw=$GWOK nh=\${NH:--}"`.trim()
}

/**
 * Script que deja la interfaz con IP estatica, ruta on-link, MTU y DNS.
 *
 * Tres capas, y las tres hacen falta:
 *
 *  1. **Sacarle la red a cloud-init.** Es lo primero y lo que mas importa.
 *     Netplan no PISA archivos, los FUSIONA: dejar el `50-cloud-init.yaml` y
 *     agregar un `99-cibercp.yaml` con otra IP termina con la interfaz teniendo
 *     LAS DOS direcciones y DOS rutas por defecto -- comprobado, y el ruteo
 *     queda a merced de cual gane. Por eso se desactiva la configuracion de red
 *     de cloud-init (su forma soportada de ceder el control) y se borra el
 *     archivo que dejo.
 *  2. `ip ...` aplica el cambio EN EL ACTO, sin depender de que gestor de red
 *     tenga la distro. Es lo que devuelve la conectividad ya mismo.
 *  3. La persistencia se escribe en el gestor que corresponda (netplan en
 *     Ubuntu/Debian, NetworkManager en AlmaLinux), porque si no el proximo
 *     reinicio vuelve a la configuracion vieja.
 *
 * La ruta al gateway va **on-link** (`ip route add <gw> dev <if>`) antes que la
 * default: con /32 -- que es lo que usa el panel en los dos modos de red-- el
 * gateway queda fuera de la subred del huesped y `ip route add default via`
 * falla con "Nexthop has invalid gateway".
 */
function buildConfigScript ({ ipAddress, prefixLen, gatewayIp, mtu, dnsServers }) {
  const dns = dnsServers.join(' ')
  return `
set -u
${BLOQUE_INTERFAZ}

# --- La red pasa a ser del panel ---------------------------------------------
# Forma soportada de que cloud-init deje de gestionar la red. Sin esto, en el
# proximo arranque vuelve a escribir su archivo y netplan lo FUSIONA con el
# nuestro: la interfaz termina con dos IPs y dos rutas por defecto.
mkdir -p /etc/cloud/cloud.cfg.d
printf 'network: {config: disabled}\\n' > /etc/cloud/cloud.cfg.d/99-cibercp-network.cfg
rm -f /etc/netplan/50-cloud-init.yaml

# --- Inmediato: poner --------------------------------------------------------
# 'replace' y no 'add': es idempotente, y va ANTES de cualquier borrado para que
# una interrupcion no deje al huesped sin red.
ip addr replace ${ipAddress}/${prefixLen} dev "$IF" 2>/dev/null || true
ip link set dev "$IF" mtu ${mtu} up 2>/dev/null || true
${gatewayIp
    ? `ip route replace ${gatewayIp}/32 dev "$IF" scope link 2>/dev/null || true
ip route replace default via ${gatewayIp} dev "$IF" onlink 2>/dev/null || true`
    : '# Sin gateway conocido no se toca ninguna ruta: ni se pone ni se saca.'}

# --- Inmediato: y recien ahora sacar lo que sobra -----------------------------
# Las OTRAS direcciones de la interfaz (la vieja tras un cambio de bridge, una
# APIPA). La nuestra nunca entra en este filtro.
for DIR in $(ip -4 -o addr show dev "$IF" 2>/dev/null | awk '{print $4}'); do
  if [ "$DIR" != "${ipAddress}/${prefixLen}" ]; then ip addr del "$DIR" dev "$IF" 2>/dev/null || true; fi
done
${gatewayIp
    ? `# Y las defaults que apunten a otro lado: dos rutas por defecto es el estado
# ambiguo que hay que evitar.
ip -4 route show default 2>/dev/null | grep -v " via ${gatewayIp} " | while read -r RUTA; do
  ip route del $RUTA 2>/dev/null || true
done`
    : ''}

# --- Persistencia ------------------------------------------------------------
if [ -d /etc/netplan ]; then
  # Se matchea por MAC, no por nombre de interfaz. El nombre NO es estable: el
  # 50-cloud-init.yaml que acabamos de borrar era el que renombraba la placa a
  # eth0 con un set-name, asi que sin el vuelve a llamarse enp1s0 en el proximo
  # arranque -- y una config escrita para eth0 deja de aplicar y la VM arranca
  # SIN IPv4 (paso de verdad al probarlo). La MAC, en cambio, es la que el panel
  # le asigno y no cambia ni al mover el bridge.
  #
  # El set-name conserva el nombre que la placa tiene AHORA, para no romperle al
  # usuario configuraciones que ya la referencien.
  MAC=$(cat /sys/class/net/"$IF"/address)
  cat > /etc/netplan/99-cibercp.yaml <<'YAML'
network:
  version: 2
  ethernets:
    cibercp0:
      match:
        macaddress: 'MACADDR'
      set-name: ETHNAME
      dhcp4: false
      addresses: [${ipAddress}/${prefixLen}]
      mtu: ${mtu}
      nameservers:
        addresses: [${dnsServers.join(', ')}]
${gatewayIp
      ? `      routes:
        - to: ${gatewayIp}/32
          scope: link
        - to: default
          via: ${gatewayIp}
          on-link: true`
      : ''}
YAML
  sed -i "s/ETHNAME/$IF/; s/MACADDR/$MAC/" /etc/netplan/99-cibercp.yaml
  chmod 600 /etc/netplan/99-cibercp.yaml
  netplan apply 2>/dev/null || true
elif command -v nmcli >/dev/null 2>&1; then
  CON=$(nmcli -g GENERAL.CONNECTION device show "$IF" 2>/dev/null | head -1)
  if [ -n "$CON" ] && [ "$CON" != "--" ]; then
    nmcli con mod "$CON" ipv4.method manual \\
      ipv4.addresses ${ipAddress}/${prefixLen} \\
      ipv4.dns "${dns}" \\
      802-3-ethernet.mtu ${mtu} 2>/dev/null || true
${gatewayIp
      ? `    # Sin \`ipv4.gateway\`: NetworkManager lo rechaza cuando queda fuera de la
    # subred. La default se expresa como ruta con next-hop, que si lo acepta.
    nmcli con mod "$CON" ipv4.gateway "" ipv4.routes "0.0.0.0/0 ${gatewayIp}" 2>/dev/null || true`
      : ''}
    nmcli con up "$CON" 2>/dev/null || true
  fi
fi

# --- Verificacion ------------------------------------------------------------
${bloqueDeVerificacion({ ipAddress, gatewayIp })}
`.trim()
}

/**
 * Script de SOLO LECTURA con el mismo veredicto que el de arriba: el agente
 * informa las direcciones IP pero no las rutas, asi que la puerta de enlace no
 * hay otra forma de averiguarla sin volver a aplicar toda la configuracion.
 */
function buildProbeScript ({ ipAddress, gatewayIp }) {
  return `
${BLOQUE_INTERFAZ}
${bloqueDeVerificacion({ ipAddress, gatewayIp })}
`.trim()
}

/** `'CIBERCP ip=1 gw=0 nh=-'` -> `{ ip: true, gateway: false, gatewayObservado: null }`. */
function leerVeredicto (out) {
  const m = VEREDICTO.exec(out || '')
  if (!m) return null
  return { ip: m[1] === '1', gateway: m[2] === '1', gatewayObservado: m[3] === '-' ? null : m[3] }
}

/**
 * Que tiene puesto el huesped ahora mismo.
 *
 * La IP se exige **exclusiva**, y no es un lujo: netplan fusiona archivos, asi
 * que un cambio de red mal aplicado deja la interfaz con la IP nueva Y la vieja,
 * y con dos rutas por defecto. Preguntando solo "¿esta la IP que espero?" ese
 * estado sucio pasa por bueno y la reconciliacion no vuelve a correr nunca --
 * que es exactamente lo que paso al probarlo. Comprobando que sea la unica,
 * converge.
 *
 * @returns {Promise<null|{ip:boolean, gateway:boolean|null, gatewayObservado:string|null}>}
 */
async function estadoDeRed (domain, { ipAddress, gatewayIp }, { timeoutMs = 60_000 } = {}) {
  const ifaces = await guestAgent.networkInterfaces(domain)
  if (!ifaces) return null // el agente no contesta: no se puede saber

  const portadora = ifaces.find((i) => i.addresses.some((a) => a.family === 'ipv4' && a.address === ipAddress))
  // Solo la interfaz que lleva la IP del panel. Las demas (docker0, veth, lo)
  // son del usuario y no son asunto nuestro.
  const ip = Boolean(portadora) &&
    portadora.addresses.filter((a) => a.family === 'ipv4' && a.address !== ipAddress).length === 0

  if (!gatewayIp) return { ip, gateway: true, gatewayObservado: null }

  const r = await guestAgent.guestExec(domain, '/bin/sh', ['-c', buildProbeScript({ ipAddress, gatewayIp })], { timeoutMs })
  const veredicto = r && !r.gone ? leerVeredicto(r.out) : null
  if (!veredicto) return { ip, gateway: null, gatewayObservado: null }

  return { ip, gateway: veredicto.gateway, gatewayObservado: veredicto.gatewayObservado }
}

/**
 * Espera al agente, comprueba IP y puerta de enlace, y las aplica si falta
 * alguna.
 *
 * `timeoutMs` es el presupuesto TOTAL, igual que en `windowsNetwork.ensureNetwork`
 * y por el mismo motivo: hoy no lo llama ninguna ruta interactiva, pero dejar las
 * dos con la misma forma evita que el proximo que lo cablee herede un endpoint
 * que puede tardar el plazo de la espera MAS el del script.
 *
 * @returns {Promise<{status:'ok'|'reparada'|'sin-agente'|'fallo', detail?:string}>}
 */
async function ensureNetwork (domain, params, { timeoutMs = 420_000 } = {}) {
  const vence = Date.now() + timeoutMs

  const ready = await guestAgent.waitUntilReady(domain, { timeoutMs })
  if (!ready) return { status: 'sin-agente', detail: 'el qemu-guest-agent no respondio a tiempo' }

  const estado = await estadoDeRed(domain, params, { timeoutMs: Math.max(15_000, Math.floor((vence - Date.now()) / 3)) })
  if (estado && estado.ip && estado.gateway) return { status: 'ok' }

  const restante = Math.max(5_000, vence - Date.now())
  const result = await guestAgent.guestExec(domain, '/bin/sh', ['-c', buildConfigScript(params)], { timeoutMs: restante })
  if (!result) return { status: 'fallo', detail: 'no se pudo ejecutar el script en el huesped (¿guest-exec deshabilitado?)' }
  if (result.gone) return { status: 'fallo', detail: 'la VM dejo de responder mientras se aplicaba' }

  const out = (result.out || '').trim()
  if (out.includes('SIN-ADAPTADOR')) return { status: 'fallo', detail: 'la VM no tiene una interfaz de red utilizable' }

  const veredicto = leerVeredicto(out)
  if (!veredicto) return { status: 'fallo', detail: out || result.err || 'salida inesperada' }
  if (!veredicto.ip) return { status: 'fallo', detail: `la IP ${params.ipAddress} no quedo aplicada` }
  if (!veredicto.gateway) {
    return {
      status: 'fallo',
      detail: `la IP quedo puesta pero la ruta por defecto hacia ${params.gatewayIp} no entro` +
        (veredicto.gatewayObservado ? ` (el huesped sale por ${veredicto.gatewayObservado})` : ' (el huesped no tiene ninguna)')
    }
  }

  return { status: 'reparada' }
}

/**
 * Version no bloqueante, para cuando el usuario no debe esperar a que la VM
 * termine de arrancar. Los errores se registran, nunca se propagan.
 *
 * 540 s = los 420 de espera MAS los 120 del script, el margen que este camino
 * tenia antes; no corre dentro de una peticion HTTP (ver `windowsNetwork`).
 */
function ensureNetworkInBackground (domain, params) {
  ensureNetwork(domain, params, { timeoutMs: 540_000 })
    .then((r) => {
      if (r.status === 'reparada') console.log(`[linux-net] ${domain}: red aplicada por el panel (${params.ipAddress})`)
      else if (r.status !== 'ok') console.warn(`[linux-net] ${domain}: ${r.status} -- ${r.detail}`)
    })
    .catch((err) => console.warn(`[linux-net] ${domain}: error inesperado -- ${err.message}`))
}

module.exports = {
  ensureNetwork,
  ensureNetworkInBackground,
  buildConfigScript,
  buildProbeScript,
  leerVeredicto,
  estadoDeRed
}
