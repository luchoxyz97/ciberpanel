'use strict'

const db = require('../db/knex')
const { ApiError } = require('../utils/errors')

/**
 * Cuanto hierro tiene cada clase, y cuanto le queda.
 *
 * ------------------------------------------------------------------------
 * LA COLA NO SE DISEÑA: SE DEDUCE
 * ------------------------------------------------------------------------
 *
 * No hay ninguna configuracion de "largo maximo de cola" ni de "cuanta gente
 * espera". El largo de cada cola es el RESULTADO de dos cosas: cuanto hierro
 * tiene la clase y cuanta demanda hay. Si la cola paga se alarga, la respuesta
 * no es tocar la cola: es correr la linea del presupuesto, o comprar hierro.
 *
 * Esa inversion es lo que hace que el sistema no mienta. Un tope de cola
 * configurable permite prometer esperas cortas sin tener con que cumplirlas.
 *
 * ------------------------------------------------------------------------
 * LAS CLASES NO SE PRESTAN HIERRO
 * ------------------------------------------------------------------------
 *
 * Si sobra lugar en el presupuesto pago, la clase gratis **no** lo toma. Suena a
 * desperdicio y es exactamente al reves: es lo que convierte la promesa paga en
 * una promesa. Con prestamos, el que paga espera a que se desocupe alguien que
 * no pago, y "sin cola" pasa a significar "sin cola casi siempre".
 *
 * El margen sin asignar --- lo que queda del host despues de las dos clases ---
 * tampoco se reparte: es lo que deja mover la linea sin apagar sesiones vivas.
 *
 * ------------------------------------------------------------------------
 * SE CUENTA LO COMPROMETIDO, NO LO QUE ESTA PRENDIDO
 * ------------------------------------------------------------------------
 *
 * Una sesion en `preparando` todavia no tiene VM encendida, pero ya tiene el
 * lugar reservado: contarla recien cuando arranque abriria una ventana en la que
 * dos altas simultaneas ven el mismo hueco. Es el mismo criterio que
 * `hostCapacity`: se cuenta lo prometido, no lo materializado.
 */

const ESTADOS_QUE_OCUPAN = ['preparando', 'activa']

/** Las clases habilitadas, por clave. */
async function clases (trx = db) {
  const filas = await trx('clases_de_servicio').where({ enabled: true })
  return new Map(filas.map((c) => [c.clave, c]))
}

async function clasePorClave (clave, trx = db) {
  const c = await trx('clases_de_servicio').where({ clave, enabled: true }).first()
  if (!c) throw ApiError.badRequest(`No existe la clase de servicio "${clave}"`)
  return c
}

/**
 * Lo que esta ocupado AHORA en una clase.
 *
 * El join a `vms` es un LEFT: una sesion en `preparando` puede no tener maquina
 * todavia y su lugar cuenta igual. Cuando no hay fila, se usa el tamaño nominal
 * que la sesion reservo -- por eso `sesiones` guarda la familia y no se deduce
 * de la VM.
 */
async function ocupado (claseId, trx = db) {
  const filas = await trx('sesiones')
    .leftJoin('vms', 'vms.id', 'sesiones.vm_id')
    .where('sesiones.clase_id', claseId)
    .whereIn('sesiones.estado', ESTADOS_QUE_OCUPAN)
    .select('vms.vcpus', 'vms.memory_mb')

  return filas.reduce((acc, f) => ({
    sesiones: acc.sesiones + 1,
    // `?? TAMAÑO_NOMINAL`: una sesion sin VM todavia reserva lo que va a pedir.
    vcpus: acc.vcpus + (Number(f.vcpus) || TAMANIO_NOMINAL.vcpus),
    memoria_mb: acc.memoria_mb + (Number(f.memory_mb) || TAMANIO_NOMINAL.memoria_mb)
  }), { sesiones: 0, vcpus: 0, memoria_mb: 0 })
}

/**
 * Lo que reserva una sesion mientras no tiene VM.
 *
 * Es el tamaño de un escritorio Linux, que es el caso comun. Windows pide mas y
 * la cuenta se corrige apenas la VM existe; mientras tanto reservar de menos es
 * mejor que reservar de mas, porque el error se ve enseguida (una VM que no
 * entra) en vez de quedar escondido como capacidad que nadie usa.
 */
const TAMANIO_NOMINAL = { vcpus: 2, memoria_mb: 2048 }

/**
 * Aritmetica pura: ¿entra una sesion mas en esta clase?
 *
 * Separada de las consultas por el mismo motivo que `hostCapacity.evaluar`: es
 * donde vive la decision, y es la unica parte que se puede probar sin base.
 *
 * Devuelve el motivo del rechazo y no un booleano: "no hay lugar" y "esta clase
 * esta apagada" se resuelven de formas distintas, y el que espera merece saber
 * cual de las dos le toco.
 */
function evaluar (clase, ocupadoAhora, pedido = TAMANIO_NOMINAL) {
  if (!clase || !clase.enabled) return { entra: false, motivo: 'clase_apagada' }
  if (ocupadoAhora.sesiones + 1 > clase.max_sesiones) return { entra: false, motivo: 'sin_lugar' }
  if (ocupadoAhora.vcpus + pedido.vcpus > clase.max_vcpus) return { entra: false, motivo: 'sin_cpu' }
  if (ocupadoAhora.memoria_mb + pedido.memoria_mb > clase.max_memoria_mb) return { entra: false, motivo: 'sin_memoria' }
  return { entra: true, motivo: null }
}

/** Junta las dos mitades. */
async function hayLugar (clave, pedido = TAMANIO_NOMINAL, trx = db) {
  const clase = await clasePorClave(clave, trx)
  return { clase, ...evaluar(clase, await ocupado(clase.id, trx), pedido) }
}

/**
 * El estado de las dos clases, para la pantalla de administracion y para la
 * pantalla del cliente que muestra la cola.
 */
async function estado (trx = db) {
  const todas = await clases(trx)
  const salida = []
  for (const clase of todas.values()) {
    const uso = await ocupado(clase.id, trx)
    const enCola = await trx('sesiones')
      .where({ clase_id: clase.id, estado: 'en_cola' }).count({ n: 'id' }).first()
    salida.push({
      clave: clase.clave,
      nombre: clase.nombre,
      presupuesto: {
        sesiones: clase.max_sesiones,
        vcpus: clase.max_vcpus,
        memoria_mb: clase.max_memoria_mb
      },
      ocupado: uso,
      en_cola: Number(enCola.n),
      // Lo que de verdad importa para decidir: cuantas mas entran.
      libres: Math.max(0, clase.max_sesiones - uso.sesiones)
    })
  }
  return salida
}

module.exports = {
  clases,
  clasePorClave,
  ocupado,
  evaluar,
  hayLugar,
  estado,
  TAMANIO_NOMINAL,
  ESTADOS_QUE_OCUPAN
}
