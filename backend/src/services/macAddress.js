'use strict'

const crypto = require('node:crypto')
const db = require('../db/knex')

const PREFIX = '52:54:00' // rango "locally administered" que libvirt usa por convencion

function randomOctet () {
  return crypto.randomInt(0, 256).toString(16).padStart(2, '0')
}

/**
 * Genera una MAC unica (no usada por ninguna VM, incluidas las adoptadas).
 * Reintenta ante colision, que en la practica es virtualmente imposible con
 * 3 octetos aleatorios.
 */
async function generateUniqueMac (trx = db) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const mac = `${PREFIX}:${randomOctet()}:${randomOctet()}:${randomOctet()}`
    const taken = await trx('vms').where({ mac_address: mac }).first()
    if (!taken) return mac
  }
  throw new Error('No se pudo generar una MAC unica tras 5 intentos')
}

module.exports = { generateUniqueMac }
