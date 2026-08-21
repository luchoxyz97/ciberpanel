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
    const seco = dryRun()

    await fs.mkdir(path.dirname(finalPath), { recursive: true })
    await fs.writeFile(tmpPath, text, { mode: 0o600 })

    try {
      await exec('nft', ['-c', '-f', tmpPath])
      if (seco) {
        // Se valido pero no se aplica. El ruleset queda al lado del vigente
        // para poder leerlo, y el vigente no se toca.
        await fs.rename(tmpPath, `${finalPath}.dryrun`)
        console.warn(`[nft] DRY RUN: ruleset validado y NO aplicado (${finalPath}.dryrun)`)
        return { applied: false, path: `${finalPath}.dryrun` }
      }
      await exec('nft', ['-f', tmpPath])
      await fs.rename(tmpPath, finalPath)
      return { applied: true, path: finalPath }
    } catch (err) {
      await fs.unlink(tmpPath).catch(() => {})
      throw new Error(`nft -f fallo: ${(err.stderr || err.message).trim()}`)
    }
  })
}

/**
 * Modo seco: valida el ruleset con `nft -c -f` pero no lo aplica.
 *
 * Existe porque probar el motor de red a mano requeria pisar el `require.cache`
 * de este modulo ANTES de que `networkEngine` lo capturara. Un `require` en el
 * orden equivocado -que es facilisimo de escribir- convierte una prueba en una
 * escritura real al firewall del host, con VMs ficticias adentro. Ya paso.
 *
 * Se lee en CADA llamada y no al cargar el modulo, para que quede claro que el
 * interruptor es del proceso y no del import, y avisa por consola cada vez: si
 * alguien lo deja puesto en produccion, el firewall dejaria de actualizarse en
 * silencio y eso seria peor que el problema que resuelve.
 */
function dryRun () {
  return process.env.CIBERCP_NFT_DRY_RUN === '1'
}

module.exports = { applyRuleset }
