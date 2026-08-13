#!/usr/bin/env node
'use strict'

/**
 * Herramienta de importacion masiva para el pool de IPs.
 *
 * La fuente de verdad del pool es la tabla `ip_pool`: se administra desde el
 * panel (`POST /api/ip-pool`) y se lee siempre de la base. Este script existe
 * solo para el arranque, o para cargar de una vez un lote grande de IPs sin
 * tener que darlas de alta una por una.
 *
 * No corre solo: no es un seed, hay que invocarlo a mano. Es **puramente
 * aditivo** — nunca modifica ni borra lo que ya esta en la base, asi que una IP
 * que diste de baja desde el panel no reaparece.
 *
 * `--from-wireguard` reconoce DOS formas, y no una:
 *
 *   PostUp = ip route add &lt;ip&gt;/32 dev &lt;bridge&gt;    -&gt; entregable  (status free)
 *   PostUp = ip addr  add &lt;ip&gt;/32 dev &lt;bridge&gt;    -&gt; del HOST    (status reserved)
 *
 * La segunda existia y se saltaba. El efecto: el bloque contratado tenia 17
 * direcciones y el pool mostraba 16 -- faltaba justamente la del propio
 * servidor, que es donde escucha el panel. No es "una IP que no hace falta
 * cargar": si no esta en la tabla, nada le impide a un administrador darla de
 * alta despues como libre y que el asignador se la entregue a una VM, que se
 * llevaria puesto el acceso al panel. Por eso entra, y entra RESERVADA.
 *
 * Que sea `ip addr add` y no `ip route add` es exactamente lo que la distingue:
 * una direccion del host no se rutea HACIA una VM, vive EN el bridge.
 *
 * Uso:
 *   node scripts/import-ips.js --ips 1.2.3.4,5.6.7.8      # lista explicita
 *   node scripts/import-ips.js --from-file ips.txt        # una IP por linea
 *   node scripts/import-ips.js --from-wireguard           # lee wg0.conf
 *   node scripts/import-ips.js --from-routes              # lee la tabla de ruteo
 *
 *   --gateway <ip>   por defecto VM_GATEWAY del .env
 *   --mtu <n>        por defecto VM_MTU del .env
 *   --apply          escribe; sin este flag solo muestra que haria
 */

const fs = require('node:fs')
const net = require('node:net')
const { execFileSync } = require('node:child_process')

const config = require('../src/config')
const db = require('../src/db/knex')

const WG_CONF = '/etc/wireguard/wg0.conf'

function parseArgs (argv) {
  const args = { apply: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--apply') args.apply = true
    else if (a === '--from-wireguard') args.source = 'wireguard'
    else if (a === '--from-routes') args.source = 'routes'
    else if (a === '--from-file') { args.source = 'file'; args.file = argv[++i] }
    else if (a === '--ips') { args.source = 'list'; args.list = argv[++i] }
    else if (a === '--gateway') args.gateway = argv[++i]
    else if (a === '--mtu') args.mtu = Number(argv[++i])
    else if (a === '--help' || a === '-h') args.help = true
    else throw new Error(`Argumento desconocido: ${a}`)
  }
  return args
}

const NOTA_HOST = 'Direccion del propio servidor (ahi escucha el panel): no se entrega a ninguna VM'

function fromWireguard () {
  if (!fs.existsSync(WG_CONF)) throw new Error(`No existe ${WG_CONF}`)
  const conf = fs.readFileSync(WG_CONF, 'utf8')
  // `route|addr` en el mismo regex y no dos pasadas: asi el orden de aparicion
  // en el archivo decide, y una direccion que figurara de las dos formas no
  // puede terminar contada dos veces con estados distintos.
  const re = new RegExp(
    String.raw`^\s*PostUp\s*=\s*ip\s+(route|addr)\s+add\s+(\d+\.\d+\.\d+\.\d+)/32\s+dev\s+${config.infra.bridge}\b`,
    'gm'
  )
  const porIp = new Map()
  let m
  while ((m = re.exec(conf)) !== null) {
    // La primera aparicion manda: si una direccion ya entro como del host, una
    // ruta posterior no la degrada a entregable.
    if (porIp.has(m[2])) continue
    porIp.set(m[2], m[1] === 'addr' ? { status: 'reserved', notes: NOTA_HOST } : { status: 'free' })
  }
  return [...porIp].map(([ip, extra]) => ({ ip, ...extra }))
}

function fromRoutes () {
  const out = execFileSync('ip', ['route', 'show', 'dev', config.infra.bridge], { encoding: 'utf8' })
  return out.split('\n')
    .map(l => (l.trim().match(/^(\d+\.\d+\.\d+\.\d+)(?:\/32)?\s/) || [])[1])
    .filter(Boolean)
}

function fromFile (path) {
  return fs.readFileSync(path, 'utf8')
    .split('\n')
    .map(l => l.split('#')[0].trim())
    .filter(Boolean)
}

/**
 * Todos los origenes hablan el mismo idioma: `{ ip, status, notes? }`.
 *
 * Solo `--from-wireguard` sabe distinguir una direccion del host de una
 * entregable, porque es el unico que lee el ARCHIVO donde esa diferencia esta
 * escrita. Los otros tres reciben una lista de direcciones a secas y no tienen
 * de donde deducirlo, asi que todas entran libres -- si una es del host, se la
 * marca despues desde el panel.
 */
function collect (args) {
  const libres = (ips) => ips.map(ip => ({ ip, status: 'free' }))
  switch (args.source) {
    case 'wireguard': return fromWireguard()
    case 'routes': return libres(fromRoutes())
    case 'file': return libres(fromFile(args.file))
    case 'list': return libres(args.list.split(',').map(s => s.trim()).filter(Boolean))
    default: throw new Error('Falta indicar el origen: --ips, --from-file, --from-wireguard o --from-routes')
  }
}

async function main () {
  const args = parseArgs(process.argv.slice(2))

  if (args.help || !args.source) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('/**')[1].replace(/^ \* ?/gm, ''))
    return
  }

  const encontradas = collect(args)
  const invalidas = encontradas.filter(e => !net.isIPv4(e.ip)).map(e => e.ip)
  if (invalidas.length) throw new Error(`IPs invalidas: ${invalidas.join(', ')}`)
  if (!encontradas.length) {
    console.log('No se encontro ninguna IP en el origen indicado.')
    return
  }

  const numeric = s => s.split('.').reduce((acc, o) => acc * 256 + Number(o), 0)
  const porIp = new Map()
  for (const e of encontradas) if (!porIp.has(e.ip)) porIp.set(e.ip, e)
  const unicas = [...porIp.values()].sort((a, b) => numeric(a.ip) - numeric(b.ip))

  const existentes = new Set(await db('ip_pool').pluck('ip_address'))
  const nuevas = unicas.filter(e => !existentes.has(e.ip))
  const yaEstaban = unicas.filter(e => existentes.has(e.ip))

  const gateway = args.gateway || config.infra.gateway
  const mtu = args.mtu || config.infra.mtu

  console.log(`Origen: ${args.source} — ${unicas.length} IP(s) encontradas`)
  console.log(`Ya en la base (se dejan como estan): ${yaEstaban.length}`)
  console.log(`A agregar: ${nuevas.length}`)
  // El estado se imprime SIEMPRE y no solo cuando es reservada: "por que esta
  // no la puedo asignar" se contesta en esta linea o no se contesta.
  for (const e of nuevas) {
    console.log(`  + ${e.ip}/32  gw ${gateway}  mtu ${mtu}  [${e.status}]${e.status === 'reserved' ? '  ← del host, no se entrega' : ''}`)
  }

  if (!nuevas.length) return

  if (!args.apply) {
    console.log('\nSimulacion. Volve a correr con --apply para escribir en la base.')
    return
  }

  await db('ip_pool').insert(nuevas.map(e => ({
    ip_address: e.ip,
    prefix_len: 32,
    gateway,
    mtu,
    status: e.status,
    notes: e.notes
      ? `${e.notes}. Importada con scripts/import-ips.js (--from-${args.source})`
      : `Importada con scripts/import-ips.js (--from-${args.source})`
  })))

  const reservadas = nuevas.filter(e => e.status === 'reserved').length
  console.log(`\n${nuevas.length} IP(s) agregadas al pool${reservadas ? `, ${reservadas} de ellas reservadas` : ''}.`)
  console.log(`Recorda que cada una necesita su ruta "ip route add <ip>/32 dev ${config.infra.bridge}" en ${WG_CONF}: el panel no toca ese archivo.`)
  if (reservadas) {
    console.log('Las reservadas ya estan en ese archivo como "ip addr add": son del host y no necesitan ruta.')
  }
}

main()
  .catch(err => { console.error(`Error: ${err.message}`); process.exitCode = 1 })
  .finally(() => db.destroy())
