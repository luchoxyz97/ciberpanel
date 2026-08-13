'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')

const exec = promisify(execFile)

/**
 * Lo que hay que hacer en el HOST para que una direccion del pool exista.
 *
 * Son dos operaciones distintas segun el modo, y la diferencia no es de estilo:
 *
 *   PROVEEDOR   `ip route add <ip>/32 dev wanip`
 *               La direccion llega por el tunel y se RUTEA hacia el bridge. El
 *               host no la tiene puesta en ninguna interfaz y no hace ARP por
 *               ella: quien la anuncia es la red del proveedor, aguas arriba.
 *
 *   LABORATORIO `ip addr add <ip>/32 dev <NIC de la LAN>`
 *               La direccion es de la red de casa, y ahi no hay nadie aguas
 *               arriba que la anuncie. Para que la impresora y el celular
 *               encuentren la VM, alguien tiene que CONTESTAR EL ARP, y eso solo
 *               lo hace el host si la tiene puesta. Una ruta no alcanza: el
 *               paquete nunca llegaria a este host.
 *
 * Las dos son idempotentes a proposito: un alta puede reintentarse sin fallar si
 * ya estaba, y una baja no debe romper si ya no esta.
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

/**
 * Le pone al host una direccion mas en una interfaz, para que responda su ARP.
 *
 * `/32` y no el prefijo de la LAN: la interfaz ya tiene su direccion principal
 * con la mascara real (`192.168.15.2/24`), que es la que define la subred y la
 * ruta conectada. Sumar una segunda con `/24` declararia la misma subred dos
 * veces; con `/32` se agrega la direccion y nada mas, que es exactamente lo que
 * se quiere.
 */
async function addLocalAddress (ip, iface) {
  try {
    await exec('ip', ['addr', 'add', `${ip}/32`, 'dev', iface])
  } catch (err) {
    // "File exists" = ya la tenia. Es el caso normal de un reintento.
    const msg = String(err.stderr || err.message || '')
    if (/File exists/.test(msg)) return
    throw new Error(`No se pudo poner la direccion ${ip}/32 en ${iface}: ${msg}`)
  }
}

async function delLocalAddress (ip, iface) {
  try {
    await exec('ip', ['addr', 'del', `${ip}/32`, 'dev', iface])
  } catch (err) {
    const msg = String(err.stderr || err.message || '')
    if (/Cannot assign requested address|Cannot find device|No such/.test(msg)) return
    throw new Error(`No se pudo quitar la direccion ${ip}/32 de ${iface}: ${msg}`)
  }
}

module.exports = { addRoute, delRoute, addLocalAddress, delLocalAddress }
