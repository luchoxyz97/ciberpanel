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
 * Suma lo ocupado. Aritmetica pura, separada para poder probarla sin base.
 *
 * `reservado(fila)` dice cuanto cuenta una sesion que TODAVIA NO TIENE MAQUINA:
 * el join es un LEFT porque una sesion en `preparando` ocupa su lugar aunque la
 * VM tarde treinta segundos en existir.
 */
function sumarOcupado (filas, reservado) {
  return filas.reduce((acc, f) => {
    const r = Number(f.vcpus) ? null : reservado(f)
    return {
      sesiones: acc.sesiones + 1,
      vcpus: acc.vcpus + (Number(f.vcpus) || r.vcpus),
      memoria_mb: acc.memoria_mb + (Number(f.memory_mb) || r.memoria_mb)
    }
  }, { sesiones: 0, vcpus: 0, memoria_mb: 0 })
}

/**
 * Lo que esta ocupado AHORA en una clase.
 *
 * ------------------------------------------------------------------------
 * LA SESION QUE TODAVIA NO TIENE MAQUINA RESERVA LO QUE VA A PEDIR
 * ------------------------------------------------------------------------
 *
 * Y eso es lo que se corrigio: antes reservaba `TAMANIO_NOMINAL` --- 2 vCPU y
 * 2048 MB ---, que era el tamaño de la clase cuando esto se escribio y hoy es
 * LA MITAD de lo que reparte la gratis. Desde que cada plantilla puede tener su
 * plan, ese numero fijo no se parece a nada: la clase contaba de menos y podia
 * dejar entrar sesiones que no entran.
 *
 * Ahora se le pregunta al plan de SU plantilla en ESTA clase, que es de donde
 * `entregar` va a sacar el tamaño real un segundo despues.
 */
async function ocupado (claseId, trx = db) {
  const [filas, clase, planes] = await Promise.all([
    trx('sesiones')
      .leftJoin('vms', 'vms.id', 'sesiones.vm_id')
      .where('sesiones.clase_id', claseId)
      .whereIn('sesiones.estado', ESTADOS_QUE_OCUPAN)
      .select('vms.vcpus', 'vms.memory_mb', 'sesiones.template_id'),
    trx('clases_de_servicio').where({ id: claseId }).first(),
    planesDeLaClase(claseId, trx)
  ])

  const base = tamanioDe(clase)
  return sumarOcupado(filas, (f) => planes.get(f.template_id) || base)
}

/**
 * El tamaño con el que atiende una clase.
 *
 * Sale de la fila de la clase y ya no de una constante: el tamaño de la maquina
 * que recibe un cliente define cuantas sesiones entran en el host, y esa
 * decision no puede exigir un despliegue. Se editaba en "Topes".
 *
 * El default de respaldo existe para el caso en que la fila venga incompleta:
 * reservar de menos es mejor que reservar de mas --- el error se ve enseguida,
 * como una VM que no entra, en vez de quedar escondido como capacidad ociosa.
 */
function tamanioDe (clase) {
  return {
    vcpus: Number(clase?.vcpus) || 2,
    memoria_mb: Number(clase?.memoria_mb) || 2048,
    disco_gb: Number(clase?.disco_gb) || 20
  }
}

/**
 * El tamano con el que atiende una clase PARA UNA IMAGEN CONCRETA.
 *
 * Es una tabla de dos entradas y no de una, porque la respuesta correcta
 * depende de las dos cosas: un Windows 11 con 2 GB no arranca, un XFCE sobre
 * Debian con 8 GB es hierro regalado, y el mismo Windows tiene que dar menos en
 * la sesion gratis que en la paga. Ver la migracion `cada_plantilla_su_plan`.
 *
 * Sin fila, manda la clase. O sea: no configurar nada deja el comportamiento
 * que habia antes de que esta tabla existiera, que es como tiene que ser --- un
 * catalogo entero sin planes cargados no puede quedar sin tamano ---.
 */
async function tamanioPara (clase, templateId, trx = db) {
  const base = tamanioDe(clase)
  if (!clase?.id || !templateId) return base
  const plan = await trx('planes_de_plantilla')
    .where({ clase_id: clase.id, template_id: templateId }).first()
  if (!plan) return base
  return {
    vcpus: Number(plan.vcpus) || base.vcpus,
    memoria_mb: Number(plan.memoria_mb) || base.memoria_mb,
    disco_gb: Number(plan.disco_gb) || base.disco_gb
  }
}

/**
 * Los planes de una clase, indexados por plantilla.
 *
 * Una sola consulta para todo el catalogo: la pantalla de eleccion muestra el
 * tamano de CADA sistema, y preguntarlo de a uno serian tantas consultas como
 * plantillas cada vez que alguien abre la pantalla.
 */
async function planesDeLaClase (claseId, trx = db) {
  if (!claseId) return new Map()
  const filas = await trx('planes_de_plantilla').where({ clase_id: claseId })
  return new Map(filas.map((p) => [p.template_id, {
    vcpus: Number(p.vcpus),
    memoria_mb: Number(p.memoria_mb),
    disco_gb: Number(p.disco_gb)
  }]))
}

/** Respaldo para cuando todavia no hay clase a mano. */
const TAMANIO_NOMINAL = { vcpus: 2, memoria_mb: 2048, disco_gb: 20 }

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
  sumarOcupado,
  tamanioDe,
  tamanioPara,
  planesDeLaClase,
  clasePorClave,
  ocupado,
  evaluar,
  hayLugar,
  estado,
  TAMANIO_NOMINAL,
  ESTADOS_QUE_OCUPAN
}
