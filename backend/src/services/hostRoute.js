'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const exec = promisify(execFile)

/**
 * Rutas /32 hacia una IP publica dedicada, en el bridge correspondiente
 * (`wanip` hoy). Solo aplica a bridges `mode='dedicated_ip'` -las VMs en
 * `nat_shared` no tienen ruta propia, comparten la IP de salida NAT.
 *
 * Idempotente a proposito: un alta puede reintentarse sin fallar si la ruta ya
 * existe, y una baja no debe romper si ya no esta.
 */

async function addRoute (ip, bridge) {
  try {
    await exec('ip', ['route', 'replace', `${ip}/32`, 'dev', bridge])
  } catch (err) {
    throw new Error(`No se pudo agregar la ruta ${ip}/32 dev ${bridge}: ${err.stderr || err.message}`)
  }
}

async function delRoute (ip, bridge) {
  try {
    await exec('ip', ['route', 'del', `${ip}/32`, 'dev', bridge])
  } catch (err) {
    // "Cannot find device" / "No such process" = ya no estaba: no es un fallo real.
    const msg = String(err.stderr || err.message || '')
    if (/Cannot find device|No such process|No such file or directory/.test(msg)) return
    throw new Error(`No se pudo quitar la ruta ${ip}/32 dev ${bridge}: ${msg}`)
  }
}

module.exports = { addRoute, delRoute }
