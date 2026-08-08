'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const db = require('../db/knex')

/**
 * Persiste en /etc/wireguard/wg0.conf el bloque de rutas /32 del pool
 * completo de IPs (todas, no solo las asignadas -asi sobreviven un
 * `wg-quick down/up` sin que el panel tenga que reconstruirlas a mano).
 *
 * Se toca SOLO un bloque delimitado, con escritura atomica (archivo temporal
 * + rename); todo lo demas del archivo (Interface, Peer, Table=off, MSS
 * clamp) queda intacto. No se recarga wg0 -eso cortaria el tunel activo-,
 * solo se deja el archivo listo para la proxima vez que alguien lo reinicie.
 */

const WG_CONF_PATH = process.env.WG_CONF_PATH || '/etc/wireguard/wg0.conf'
const BEGIN = '# --- VPSCP:BEGIN (no editar a mano, se regenera) ---'
const END = '# --- VPSCP:END ---'

let queue = Promise.resolve()
function enqueue (fn) {
  const result = queue.then(fn, fn)
  queue = result.catch(() => {})
  return result
}

async function persistToConfig (bridge) {
  return enqueue(async () => {
    const ips = await db('ip_pool').select('ip_address').orderByRaw('INET_ATON(ip_address)')

    const block = [
      BEGIN,
      ...ips.map(r => `PostUp = ip route add ${r.ip_address}/32 dev ${bridge} || true`),
      ...ips.map(r => `PreDown = ip route del ${r.ip_address}/32 dev ${bridge} || true`),
      END
    ].join('\n')

    const original = await fs.readFile(WG_CONF_PATH, 'utf8')
    const blockRe = new RegExp(`${BEGIN}[\\s\\S]*?${END}`, 'm')
    const next = blockRe.test(original) ? original.replace(blockRe, block) : `${original.trimEnd()}\n\n${block}\n`

    const tmpPath = path.join(path.dirname(WG_CONF_PATH), `.wg0.conf.tmp-${process.pid}`)
    await fs.writeFile(tmpPath, next, { mode: 0o600 })
    await fs.rename(tmpPath, WG_CONF_PATH)
  })
}

module.exports = { persistToConfig, WG_CONF_PATH }
