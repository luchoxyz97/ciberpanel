'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const config = require('../config')

const exec = promisify(execFile)

// Serializa aplicaciones concurrentes: dos requests que disparan syncAllRules
// al mismo tiempo no deben pisarse el archivo temporal.
let queue = Promise.resolve()
function enqueue (fn) {
  const result = queue.then(fn, fn)
  queue = result.catch(() => {})
  return result
}

/**
 * Escribe el ruleset a un archivo temporal, lo valida con `nft -c -f`
 * (sintaxis, no aplica nada), y solo si valida lo aplica de verdad con
 * `nft -f`. Si el archivo no valida, la tabla vigente queda intacta.
 *
 * **Se reaplica siempre, aunque el ruleset generado sea identico al ya escrito.**
 * Saltear la reaplicacion cuando el texto no cambio parece gratis y no lo es:
 * el reconcile periodico existe justamente para deshacer un `nft flush` hecho a
 * mano en una emergencia, y en ese caso el archivo en disco sigue siendo el
 * correcto mientras el kernel no tiene ninguna regla. Comparar contra el archivo
 * daria "no hay nada que hacer" con el firewall abierto. Son dos procesos cada
 * quince minutos: el precio de que el reconcile signifique algo.
 */
async function applyRuleset (text) {
  return enqueue(async () => {
    const finalPath = config.network.nftRulesPath
    const tmpPath = `${finalPath}.tmp-${process.pid}`

    await fs.mkdir(path.dirname(finalPath), { recursive: true })
    await fs.writeFile(tmpPath, text, { mode: 0o600 })

    try {
      await exec('nft', ['-c', '-f', tmpPath])
      await exec('nft', ['-f', tmpPath])
      await fs.rename(tmpPath, finalPath)
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {})
      throw new Error(`nft -f fallo: ${(err.stderr || err.message).trim()}`)
    }
  })
}

module.exports = { applyRuleset }
