'use strict'

const crypto = require('node:crypto')
const config = require('../config')

/**
 * Cifrado simetrico para los secretos que el panel SI tiene que poder volver a
 * leer.
 *
 * Es la excepcion, no la regla: el panel NO GUARDA las contrasenas de las VMs --
 * se muestran una vez y despues solo queda su hash-- y los refresh tokens se
 * guardan como sha256, que es de una sola via. La clave privada de un peer de
 * VPN no puede seguir ese camino, porque el requisito es que el dueno vuelva a
 * bajar el .conf o el QR cuando se le pierda el dispositivo. Entonces se guarda,
 * pero cifrada: un volcado de la base sin la clave del `.env` no entrega ninguna
 * VPN.
 *
 * Matiz que cambio el 2026-08-09 y que conviene no confundir con lo anterior:
 * desde entonces la contrasena inicial de una VM SI SALE del panel, por correo
 * (ver `config/emailTemplates.js`, `vm.created.*`). Eso no altera lo de arriba
 * -- la contrasena sigue sin persistirse, y el panel no puede volver a mostrarla--
 * pero si significa que ahora vive en el buzon del destinatario. Lo unico que
 * queda acotado del lado del panel es la ventana en `mail_queue.variables`, que
 * `mailQueue` borra apenas el correo sale.
 *
 * AES-256-GCM y no CBC ni CTR porque es autenticado: si alguien edita el
 * ciphertext en la base, el descifrado FALLA en vez de devolver bytes basura
 * que despues terminarian escritos en un .conf que no conecta y no dice por que.
 */

const ALGORITHM = 'aes-256-gcm'
const IV_BYTES = 12 // el tamano nominal de GCM; con otro, Node reduce la seguridad de la etiqueta
const KEY_BYTES = 32

let cachedKey = null

/**
 * La clave del `.env`, validada. Falla ACA y no al arrancar el proceso: un
 * despliegue que todavia no usa la VPN tiene que poder levantar sin esta
 * variable, y quien la necesita es el alta del primer peer.
 */
function key () {
  if (cachedKey) return cachedKey

  const raw = config.network.vpn.keySecret
  if (!raw) {
    throw new Error(
      'Falta VPN_KEY_SECRET en el .env del backend: sin esa clave no se puede guardar ' +
      'la clave privada de un peer. Generar con `openssl rand -base64 32`.'
    )
  }

  const buf = Buffer.from(raw, 'base64')
  if (buf.length !== KEY_BYTES) {
    throw new Error(
      `VPN_KEY_SECRET tiene ${buf.length} bytes y AES-256 necesita ${KEY_BYTES}. ` +
      'Regenerar con `openssl rand -base64 32`.'
    )
  }

  cachedKey = buf
  return cachedKey
}

/** `iv:tag:ciphertext`, los tres en base64. */
function seal (plaintext) {
  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv(ALGORITHM, key(), iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map(b => b.toString('base64')).join(':')
}

function open (sealed) {
  const parts = String(sealed).split(':')
  if (parts.length !== 3) throw new Error('Secreto con formato invalido: se esperaba iv:tag:ciphertext')

  const [iv, tag, ciphertext] = parts.map(p => Buffer.from(p, 'base64'))
  const decipher = crypto.createDecipheriv(ALGORITHM, key(), iv)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}

/**
 * Para que una ruta pueda avisar "falta configurar VPN_KEY_SECRET" con un 4xx
 * entendible en vez de reventar con un 500 a mitad de una transaccion.
 */
function isConfigured () {
  try {
    key()
    return true
  } catch {
    return false
  }
}

module.exports = { seal, open, isConfigured }
