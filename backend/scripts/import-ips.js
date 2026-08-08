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

function fromWireguard () {
  if (!fs.existsSync(WG_CONF)) throw new Error(`No existe ${WG_CONF}`)
  const conf = fs.readFileSync(WG_CONF, 'utf8')
  const re = new RegExp(String.raw`^\s*PostUp\s*=\s*ip route add\s+(\d+\.\d+\.\d+\.\d+)/32\s+dev\s+${config.infra.bridge}\b`, 'gm')
  const ips = new Set()
  let m
  while ((m = re.exec(conf)) !== null) ips.add(m[1])
  return [...ips]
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

function collect (args) {
  switch (args.source) {
    case 'wireguard': return fromWireguard()
    case 'routes': return fromRoutes()
    case 'file': return fromFile(args.file)
    case 'list': return args.list.split(',').map(s => s.trim()).filter(Boolean)
    default: throw new Error('Falta indicar el origen: --ips, --from-file, --from-wireguard o --from-routes')
  }
}

async function main () {
  const args = parseArgs(process.argv.slice(2))

  if (args.help || !args.source) {
    console.log(fs.readFileSync(__filename, 'utf8').split('*/')[0].split('/**')[1].replace(/^ \* ?/gm, ''))
    return
  }

  const ips = collect(args)
  const invalidas = ips.filter(ip => !net.isIPv4(ip))
  if (invalidas.length) throw new Error(`IPs invalidas: ${invalidas.join(', ')}`)
  if (!ips.length) {
    console.log('No se encontro ninguna IP en el origen indicado.')
    return
  }

  const numeric = s => s.split('.').reduce((acc, o) => acc * 256 + Number(o), 0)
  const unicas = [...new Set(ips)].sort((a, b) => numeric(a) - numeric(b))

  const existentes = new Set(await db('ip_pool').pluck('ip_address'))
  const nuevas = unicas.filter(ip => !existentes.has(ip))
  const yaEstaban = unicas.filter(ip => existentes.has(ip))

  const gateway = args.gateway || config.infra.gateway
  const mtu = args.mtu || config.infra.mtu

  console.log(`Origen: ${args.source} — ${unicas.length} IP(s) encontradas`)
  console.log(`Ya en la base (se dejan como estan): ${yaEstaban.length}`)
  console.log(`A agregar: ${nuevas.length}`)
  for (const ip of nuevas) console.log(`  + ${ip}/32  gw ${gateway}  mtu ${mtu}`)

  if (!nuevas.length) return

  if (!args.apply) {
    console.log('\nSimulacion. Volve a correr con --apply para escribir en la base.')
    return
  }

  await db('ip_pool').insert(nuevas.map(ip => ({
    ip_address: ip,
    prefix_len: 32,
    gateway,
    mtu,
    status: 'free',
    notes: `Importada con scripts/import-ips.js (--from-${args.source})`
  })))

  console.log(`\n${nuevas.length} IP(s) agregadas al pool.`)
  console.log(`Recorda que cada una necesita su ruta "ip route add <ip>/32 dev ${config.infra.bridge}" en ${WG_CONF}: el panel no toca ese archivo.`)
}

main()
  .catch(err => { console.error(`Error: ${err.message}`); process.exitCode = 1 })
  .finally(() => db.destroy())
