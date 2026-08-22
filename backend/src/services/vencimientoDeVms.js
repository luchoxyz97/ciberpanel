'use strict'

const db = require('../db/knex')
const sesiones = require('./sesiones')
const vmProvisioning = require('./vmProvisioning')

/**
 * El reloj de las maquinas: al llegar la fecha, se BORRAN.
 *
 * ------------------------------------------------------------------------
 * SE BORRAN, NO SE APAGAN
 * ------------------------------------------------------------------------
 *
 * La primera version las apagaba, con el argumento de que una maquina tiene el
 * trabajo de alguien adentro y borrar solo en una fecha es irreversible. Es un
 * buen argumento **para un cloud**, y esto no es un cloud: es un ciber.
 *
 * Una maquina apagada que nadie va a volver a prender es disco ocupado por algo
 * que ya no existe --- y el disco es el recurso que se termina primero. Peor
 * todavia, es una promesa implicita de que los archivos siguen ahi: si el dia de
 * mañana alguien la prende y encuentra su trabajo, el modelo pasa a incluir un
 * almacenamiento persistente que nunca se vendio ni se dimensiono. Vencer tiene
 * que significar lo mismo que significa en la puerta de un ciber de verdad.
 *
 * El resguardo NO esta en dudar al ejecutar, esta en que poner la fecha sea una
 * decision explicita: `expira_at` es NULL por defecto, no lo escribe nadie mas
 * que un administrador, la pantalla dice en rojo que al llegar la fecha se borra
 * con su disco, y `sin_cargo` esta ahi justamente para frenarlo sin perder el
 * dato.
 *
 * ------------------------------------------------------------------------
 * DOS CAMINOS DE BORRADO, Y NO SON INTERCAMBIABLES
 * ------------------------------------------------------------------------
 *
 * Si la maquina es de una SESION viva, se termina la sesion: eso destruye la VM
 * y ademas cierra el reloj, marca el motivo y deja libre el lugar en la cola.
 * Borrar la VM por abajo dejaria una sesion `activa` apuntando a una maquina que
 * ya no existe --- y el cliente vería un reloj corriendo sobre nada.
 *
 * Si no lo es, `deleteVm`: dominio, disco, seed, y la direccion privada liberada
 * con su limpieza de conntrack.
 */

/** Las que hay que borrar ahora. Consulta pura, sin efectos: se prueba sola. */
function consultaDeVencidas () {
  return db('vms')
    .whereNotNull('expira_at')
    .where('expira_at', '<', db.fn.now())
    .where('sin_cargo', false)
    .select('id', 'name')
}

/**
 * Borra lo vencido. Best-effort por maquina: que una falle no puede dejar sin
 * revisar a las que siguen --- que es exactamente lo que pasaria con un `throw`
 * en el medio del bucle.
 */
async function barrer () {
  const vencidas = await consultaDeVencidas()
  let borradas = 0

  for (const fila of vencidas) {
    try {
      // Se relee la VM entera dentro del bucle, y no se confia en el `SELECT`
      // de arriba: entre la consulta y el borrado alguien pudo ponerle
      // `sin_cargo` o correrle la fecha, y destruir igual seria destruir algo
      // que un administrador acaba de decidir conservar.
      const vm = await db('vms').where({ id: fila.id }).first()
      if (!vm) continue
      if (vm.sin_cargo) continue
      if (!vm.expira_at || new Date(vm.expira_at).getTime() > Date.now()) continue

      await borrarPorVencimiento(vm)
      borradas++
      console.log(`[vencimiento] ${vm.name} vencio y se borro`)
    } catch (err) {
      console.error(`[vencimiento] no se pudo borrar ${fila.name}: ${err.message}`)
    }
  }

  return { borradas }
}

/**
 * El borrado en si. Separado de `barrer` porque lo comparte la ruta: poner una
 * fecha ya pasada borra EN EL ACTO, sin esperar la pasada del minuto.
 */
async function borrarPorVencimiento (vm) {
  const sesion = await db('sesiones')
    .where({ vm_id: vm.id })
    .whereIn('estado', sesiones.VIVAS)
    .first()

  if (sesion) {
    // `devolver: false`: se acabo el tiempo, no se termino a proposito. No hay
    // sobrante que acreditar --- devolverlo seria pagarle a alguien por el tiempo
    // que NO uso de un plazo que ya se le vencio.
    await sesiones.terminar(sesion.id, { motivo: 'sin_tiempo', devolver: false })
    return
  }

  await vmProvisioning.deleteVm(vm)
}

module.exports = { barrer, borrarPorVencimiento, consultaDeVencidas }
