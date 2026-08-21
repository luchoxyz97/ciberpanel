'use strict'

const db = require('../db/knex')
const presupuesto = require('./presupuesto')

/**
 * La cola: posicion y cuanto falta.
 *
 * ------------------------------------------------------------------------
 * LA ESTIMACION ES REAL O NO SE MUESTRA
 * ------------------------------------------------------------------------
 *
 * Cada sesion activa tiene un `vence_at` conocido. Eso permite calcular cuando
 * se libera la proxima maquina en vez de inventar un promedio: si hay tres
 * lugares y cinco esperando, el tercero de la fila entra cuando venza la
 * tercera sesion que termine.
 *
 * Un tiempo inventado es la forma mas rapida de perder a quien espera. La
 * primera vez que el cartel diga "faltan 2 minutos" y pasen diez, nadie vuelve a
 * creerle --- ni a ese cartel ni a ningun otro del panel.
 *
 * ------------------------------------------------------------------------
 * HAY QUE SUMARLE EL ARRANQUE
 * ------------------------------------------------------------------------
 *
 * Cuando se libera un lugar, la maquina siguiente todavia tarda su medio minuto
 * en estar lista. Si no se cuenta, el reloj miente **justo al final**, que es
 * cuando mas se lo mira: llega a cero y no pasa nada. Se suma siempre, aunque
 * empeore el numero, porque un numero pesimista que se cumple vale mas que uno
 * optimista que no.
 *
 * ------------------------------------------------------------------------
 * SIN VENCIMIENTOS NO SE INVENTA UN NUMERO
 * ------------------------------------------------------------------------
 *
 * Si la clase esta llena de sesiones sin `vence_at` --- no deberia pasar, pero es
 * el estado en el que queda una sesion en `preparando` --- se devuelve `null` y
 * la pantalla dice "en breve" en vez de un tiempo falso.
 */

/** Cuanto tarda una maquina en estar lista, una vez que hay lugar. */
const SEGUNDOS_DE_ARRANQUE = 45

/**
 * La foto de la cola de una clase.
 *
 * Devuelve la lista de los que esperan, en orden, con la posicion y el tiempo
 * estimado de cada uno. Se calcula todo junto y no por sesion: el tiempo del
 * cuarto depende de los tres que tiene adelante, asi que preguntarlo de a uno
 * daria respuestas incoherentes entre si.
 */
async function foto (clave, trx = db) {
  const clase = await presupuesto.clasePorClave(clave, trx)
  const uso = await presupuesto.ocupado(clase.id, trx)
  const libresAhora = Math.max(0, clase.max_sesiones - uso.sesiones)

  const enCola = await trx('sesiones')
    .where({ clase_id: clase.id, estado: 'en_cola' })
    .orderBy('solicitada_at')
    .select('id', 'user_id', 'solicitada_at')

  // Cuando se libera cada lugar. Las que no tienen vencimiento quedan afuera:
  // no se sabe cuando terminan y meterlas con un valor inventado contaminaria
  // todas las estimaciones de abajo.
  const vencimientos = (await trx('sesiones')
    .where({ clase_id: clase.id, estado: 'activa' })
    .whereNotNull('vence_at')
    .orderBy('vence_at')
    .pluck('vence_at'))
    .map((v) => new Date(v).getTime())

  const ahora = Date.now()
  return {
    clase: clase.clave,
    total: enCola.length,
    libres: libresAhora,
    espera: enCola.map((s, i) => ({
      id: s.id,
      user_id: s.user_id,
      // 1-based: el cartel dice "3 de 11", no "2 de 11".
      posicion: i + 1,
      de: enCola.length,
      segundos_estimados: estimar(i, libresAhora, vencimientos, ahora)
    }))
  }
}

/**
 * Cuanto falta para el que esta en la posicion `indice` (0-based).
 *
 * Pura y exportada: es la unica parte que decide algo y la unica que se puede
 * probar sin base.
 *
 *  - Si hay lugar libre para el, es el arranque y nada mas.
 *  - Si no, tiene que esperar a que se desocupe el lugar numero
 *    `indice - libres`, contando los vencimientos de menor a mayor.
 *  - Si no hay tantos vencimientos conocidos, `null`: no se sabe.
 */
function estimar (indice, libres, vencimientos, ahora = Date.now()) {
  if (indice < libres) return SEGUNDOS_DE_ARRANQUE
  const cual = indice - libres
  if (cual >= vencimientos.length) return null
  const falta = Math.max(0, vencimientos[cual] - ahora)
  return Math.round(falta / 1000) + SEGUNDOS_DE_ARRANQUE
}

/** La posicion de UNA sesion, para la pantalla del que espera. */
async function posicionDe (sesionId, trx = db) {
  const sesion = await trx('sesiones').where({ id: sesionId }).first()
  if (!sesion || sesion.estado !== 'en_cola') return null
  const clase = await trx('clases_de_servicio').where({ id: sesion.clase_id }).first()
  const f = await foto(clase.clave, trx)
  return f.espera.find((e) => e.id === sesionId) || null
}

module.exports = { foto, posicionDe, estimar, SEGUNDOS_DE_ARRANQUE }
