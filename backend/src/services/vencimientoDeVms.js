'use strict'

const db = require('../db/knex')
const libvirtDomain = require('./libvirtDomain')
const vmState = require('./vmState')

/**
 * El reloj de las maquinas del panel.
 *
 * ------------------------------------------------------------------------
 * NO ES EL DE LAS SESIONES
 * ------------------------------------------------------------------------
 *
 * Una sesion del ciber vence y **se destruye**: es efimera por definicion y hay
 * alguien en la cola esperando ese lugar. Eso lo hace `sesiones.barrer()`.
 *
 * Una maquina del panel vence y **se apaga**. Tiene el trabajo de alguien
 * adentro, y borrarla sola, en una fecha, sin nadie mirando, es irreversible.
 * Apagarla comunica lo mismo --- deja de servir --- y se puede deshacer. Borrarla
 * sigue siendo un acto explicito, con el nombre tipeado.
 *
 * ------------------------------------------------------------------------
 * `sin_cargo` LA SALTEA, Y NO TOCA LA FECHA
 * ------------------------------------------------------------------------
 *
 * Es todo el sentido del interruptor: `expira_at` sigue guardado abajo. Quitar
 * el beneficio devuelve exactamente lo que habia, incluido que la maquina se
 * apague en la pasada siguiente si esa fecha ya paso.
 */

/** Las que hay que apagar ahora. Consulta pura, sin efectos: se prueba sola. */
function consultaDeVencidas () {
  return db('vms')
    .whereNotNull('expira_at')
    .where('expira_at', '<', db.fn.now())
    .where('sin_cargo', false)
    // Las importadas del host quedan afuera aunque alguien les ponga fecha: su
    // XML y su red no los administra el panel, y apagarlas es lo mas cerca que
    // hay de tocarlas. Si hay que apagar una de esas, se apaga a mano.
    .where('xml_gestionado_por_panel', true)
    .select('id', 'name')
}

/**
 * Apaga lo vencido. Best-effort por maquina: que una falle no puede dejar sin
 * revisar a las que siguen.
 */
async function barrer () {
  const vencidas = await consultaDeVencidas()
  let apagadas = 0

  for (const vm of vencidas) {
    try {
      // Se pregunta a libvirt y no a `last_known_state`: esa columna es un cache
      // que se queda viejo, y con ella el barrido intentaria apagar cada minuto
      // una maquina que ya esta apagada.
      if ((await vmState.estadoReal(vm)) === 'shut off') continue
      await libvirtDomain.shutdownDomain(vm.name)
      await db('vms').where({ id: vm.id }).update({
        last_known_state: 'shut off', state_synced_at: db.fn.now(), updated_at: db.fn.now()
      })
      apagadas++
      console.log(`[vencimiento] ${vm.name} vencio y se apago`)
    } catch (err) {
      console.error(`[vencimiento] no se pudo apagar ${vm.name}: ${err.message}`)
    }
  }

  return { apagadas }
}

module.exports = { barrer, consultaDeVencidas }
