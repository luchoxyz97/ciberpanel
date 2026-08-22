'use strict'

const db = require('../db/knex')
const presupuesto = require('./presupuesto')
const vmProvisioning = require('./vmProvisioning')
const consoleTickets = require('./consoleTickets')
const { ApiError } = require('../utils/errors')

/**
 * El ciclo de vida de una sesion del ciber.
 *
 * ------------------------------------------------------------------------
 * HAY DOS FORMAS DE TERMINAR, Y SON DISTINTAS A PROPOSITO
 * ------------------------------------------------------------------------
 *
 *   TERMINAR (el boton)   La maquina se destruye en el acto y **los minutos
 *                         pagos que sobran vuelven al banco**.
 *   CERRARSE SIN AVISAR   La maquina **se guarda**, con sus archivos y su
 *                         contraseña, y **el reloj sigue corriendo**: esta
 *                         ocupando hierro real. Al llegar a cero se destruye.
 *
 * La asimetria no es un descuido: es lo que alinea el incentivo. El usuario
 * tiene un motivo propio para apretar "terminar" --- se guarda sus minutos ---
 * que es justo la accion que a nosotros nos conviene, porque libera una maquina.
 * Un sistema que devolviera los minutos igual en los dos casos no le daria a
 * nadie una razon para avisar.
 *
 * Lo unico que puede sorprender es que cerrar la pestaña no sea terminar, y por
 * eso **tiene que estar dicho en la pantalla, antes y no despues**.
 *
 * ------------------------------------------------------------------------
 * LO GRATIS NO ACREDITA NADA
 * ------------------------------------------------------------------------
 *
 * `clase.acredita_sobrante` es falso en gratis, y ese renglon tapa un agujero
 * grande: sin el, alguien termina su sesion gratis al minuto 2, se guarda 13,
 * pide otra, repite, y en una tarde acumulo horas sin pagar. El banco no es
 * "minutos que sobraron" sino "minutos COMPRADOS que sobraron".
 *
 * ------------------------------------------------------------------------
 * EL VENCIMIENTO ES LA UNICA VERDAD
 * ------------------------------------------------------------------------
 *
 * `vence_at` decide, y se calcula UNA vez al entregar. No se recalcula en cada
 * lectura a partir de los minutos, porque entonces el reloj dependeria de cuando
 * alguien mira. Extender mueve `vence_at`; nada mas lo toca.
 */

/** Estados en los que la sesion todavia le importa a alguien. */
const VIVAS = ['en_cola', 'preparando', 'activa']

/**
 * Cuanto se espera antes de destruir la maquina de alguien que se desconecto.
 *
 * Solo aplica a las sesiones SIN tiempo pagado --- las gratis. Una sesion paga no
 * necesita gracia: su maquina es suya hasta que se le acabe el reloj, se haya ido
 * o no. Para la gratis el criterio es el opuesto y por un motivo concreto: hay
 * alguien en la cola esperando ese lugar, y guardarle la maquina a quien se fue
 * es quitarsela a quien esta.
 */
const GRACIA_GRATIS_MS = 3 * 60 * 1000

async function claseDe (sesion, trx = db) {
  return trx('clases_de_servicio').where({ id: sesion.clase_id }).first()
}

/**
 * La sesion viva de un usuario, si tiene.
 *
 * Una por cuenta y no varias: el ciber presta UNA computadora por vez. Permitir
 * dos convertiria el presupuesto en algo que una sola persona puede agotar.
 */
async function sesionViva (userId, trx = db) {
  return trx('sesiones').where({ user_id: userId }).whereIn('estado', VIVAS).first()
}

/**
 * Pide una sesion. Devuelve la fila, ya sea entregada o en cola.
 *
 * El candado sobre la fila del usuario --- `forUpdate` --- es lo que impide que
 * dos pestañas abiertas al mismo tiempo consigan dos sesiones. Sin el, las dos
 * leen "no tiene ninguna viva" y las dos crean una.
 */
async function pedir (userId, { clase = 'gratis', templateId = null } = {}) {
  return db.transaction(async (trx) => {
    const usuario = await trx('users').where({ id: userId }).forUpdate().first()
    if (!usuario) throw ApiError.notFound(`No existe el usuario ${userId}`)

    const yaTiene = await sesionViva(userId, trx)
    if (yaTiene) throw ApiError.conflict('Ya tenés una sesión abierta. Terminala antes de pedir otra.')

    const filaClase = await presupuesto.clasePorClave(clase, trx)

    const minutos = minutosParaLaSesion(filaClase, usuario)
    if (minutos <= 0) {
      throw ApiError.badRequest('No te quedan minutos. Cargá tiempo para seguir.')
    }

    // La imagen se resuelve ACA y no al entregar.
    //
    // Si se dejara para `entregar`, la sesion entraria a la cola, el alta
    // fallaria, la sesion volveria a la cola, y el cliente se quedaria esperando
    // un turno que nunca llega -- sin ningun mensaje, porque el error vive en el
    // log del servidor. Fallar de frente es peor por un segundo y mucho mejor
    // por los quince minutos siguientes.
    //
    // Quien decide que imagenes se ofrecen es la PLANTILLA, con sus marcas
    // `en_gratis` / `en_paga`. Es la unica compuerta: antes eran tres --- la
    // clase, el usuario y la familia --- para la misma pregunta.
    const imagen = await imagenParaLaClase(filaClase.clave, templateId, trx)
    if (!imagen) {
      // Antes de dar el mensaje generico, distinguir el caso que se puede
      // NOMBRAR: la imagen existe y se ofrece, pero no entra en esta clase.
      // «No hay ninguna maquina disponible» sobre un catalogo que tiene una
      // publicada manda a buscar el problema al lado equivocado --- y quien
      // administra el ciber es el unico que puede arreglarlo, subiendo el
      // tamaño de la clase en «Topes» o publicando una plantilla mas chica.
      const ofrecida = await trx('os_templates')
        .where({ enabled: true }).where(columnaDe(filaClase.clave), true)
        .modify((q) => { if (templateId) q.where('id', templateId) })
        .orderBy('id').first()

      if (ofrecida) {
        const falta = []
        if (ofrecida.min_disk_gb > filaClase.disco_gb) falta.push(`${ofrecida.min_disk_gb} GB de disco y tu sesión da ${filaClase.disco_gb}`)
        if (ofrecida.min_memory_mb > filaClase.memoria_mb) falta.push(`${Math.round(ofrecida.min_memory_mb / 1024)} GB de memoria y tu sesión da ${Math.round(filaClase.memoria_mb / 1024)}`)
        if (falta.length) {
          throw ApiError.conflict(`«${ofrecida.name}» necesita ${falta.join(', y ')}. Avisale a quien administra el ciber.`)
        }
      }

      throw ApiError.conflict(templateId
        ? 'Esa máquina no está disponible en tu tipo de sesión'
        : 'Todavía no hay ninguna máquina disponible. Probá en un rato.')
    }

    const [id] = await trx('sesiones').insert({
      user_id: userId,
      clase_id: filaClase.id,
      template_id: imagen.id,
      familia: imagen.os_family,
      estado: 'en_cola',
      minutos_asignados: minutos,
      solicitada_at: trx.fn.now()
    })
    return trx('sesiones').where({ id }).first()
  })
}

/**
 * Cuanto tiempo le toca a esta sesion.
 *
 * En gratis, el tope de la clase y nada mas: no hay banco del que sacar. En
 * paga, TODO el saldo --- el reloj corre contra lo que el usuario tiene, y lo que
 * no use vuelve al terminar. Poner un tope artificial en paga obligaria a
 * renovar cada hora sin que nadie gane nada.
 */
function minutosParaLaSesion (clase, usuario) {
  if (clase.minutos_por_sesion > 0) return clase.minutos_por_sesion
  return Number(usuario.minutos) || 0
}

/**
 * Entrega la primera sesion de la cola que entre en el presupuesto de su clase.
 *
 * Se llama desde el barrido y despues de cada baja. Devuelve la sesion entregada
 * o `null` si no habia lugar o no habia nadie esperando.
 *
 * El orden es `solicitada_at` puro: dentro de una clase no hay prioridades. La
 * prioridad ES la clase --- por eso hay dos colas y no una con niveles.
 */
async function entregarSiguiente (clave) {
  const siguiente = await db('sesiones')
    .join('clases_de_servicio', 'clases_de_servicio.id', 'sesiones.clase_id')
    .where('clases_de_servicio.clave', clave)
    .where('sesiones.estado', 'en_cola')
    .orderBy('sesiones.solicitada_at')
    .select('sesiones.*')
    .first()
  if (!siguiente) return null

  const { entra } = await presupuesto.hayLugar(clave)
  if (!entra) return null

  return entregar(siguiente)
}

/**
 * Le da una maquina a una sesion que estaba esperando.
 *
 * Marca `preparando` ANTES de crear la VM y en su propia transaccion: eso
 * reserva el lugar en el presupuesto mientras el alta tarda sus treinta
 * segundos. Sin esa marca, dos entregas simultaneas veriran el mismo hueco.
 */
async function entregar (sesion) {
  const clase = await claseDe(sesion)

  const reservada = await db.transaction(async (trx) => {
    const actual = await trx('sesiones').where({ id: sesion.id }).forUpdate().first()
    // Puede haber cambiado entre que se eligio y que se llego aca: el usuario
    // cancelo, o el barrido la vencio. No es un error, es una carrera normal.
    if (!actual || actual.estado !== 'en_cola') return null
    await trx('sesiones').where({ id: sesion.id })
      .update({ estado: 'preparando', updated_at: trx.fn.now() })
    return true
  })
  if (!reservada) return null

  const tamanio = presupuesto.tamanioDe(clase)

  try {
    const { row, initial_password: password, initial_user: usuario } = await vmProvisioning.createVm({
      ownerId: sesion.user_id,
      body: {
        name: nombreDeVm(sesion),
        template_id: sesion.template_id,
        // El tamaño lo dice la CLASE, no una constante: es lo que define
        // cuantas sesiones entran en el host y se edita desde "Topes".
        vcpus: tamanio.vcpus,
        memory_mb: tamanio.memoria_mb,
        disk_gb: tamanio.disco_gb
      }
    })

    const vence = new Date(Date.now() + Number(sesion.minutos_asignados) * 60 * 1000)
    await db('sesiones').where({ id: sesion.id }).update({
      estado: 'activa',
      vm_id: row.id,
      vm_nombre: row.name,
      usuario,
      password,
      entregada_at: db.fn.now(),
      visto_at: db.fn.now(),
      vence_at: vence,
      updated_at: db.fn.now()
    })
    return db('sesiones').where({ id: sesion.id }).first()
  } catch (err) {
    console.error(`[sesion ${sesion.id}] no se pudo entregar la maquina: ${err.message}`)

    // Volver a la cola vale para un fallo del HOST --- libvirt caido, disco
    // lleno, un `qemu-img` que se atraganto ---: quien pidio no tiene por que
    // perder su lugar por eso, y el proximo intento puede andar.
    //
    // No vale para un fallo de VALIDACION. Un `ApiError` 4xx dice que el pedido,
    // tal como esta formulado, no puede salir bien: reintentarlo cada minuto es
    // dejar al cliente mirando «en cola: 1» hasta que se aburra, con el motivo
    // enterrado en el log del servidor. Paso el 2026-08-22 con una plantilla de
    // 80 GB pedida desde la clase gratis, que reparte 20.
    //
    // La compuerta de arriba --- `imagenParaLaClase` --- ya no deja que ese caso
    // llegue hasta aca. Esto es la red: el dia que aparezca otra incompatibilidad
    // que nadie previo, la sesion termina con su motivo en vez de colgarse.
    const permanente = err instanceof ApiError && err.status >= 400 && err.status < 500
    if (!permanente) {
      await db('sesiones').where({ id: sesion.id })
        .update({ estado: 'en_cola', updated_at: db.fn.now() })
      return null
    }

    // Los minutos vuelven enteros: se descontaron al pedir y la maquina nunca
    // existio, asi que no se consumio ni uno.
    await db.transaction(async (trx) => {
      const min = Number(sesion.minutos_asignados) || 0
      if (min > 0) await trx('users').where({ id: sesion.user_id }).increment('minutos', min)
      await trx('sesiones').where({ id: sesion.id }).update({
        estado: 'terminada',
        motivo_fin: 'error',
        minutos_devueltos: min,
        terminada_at: trx.fn.now(),
        updated_at: trx.fn.now()
      })
    })
    return null
  }
}

/**
 * El nombre del dominio de libvirt.
 *
 * Prefijo `cb-` obligatorio: `virsh define` es global y en este host conviven
 * maquinas que no son del ciber. Sin el prefijo, un nombre repetido pisaria un
 * dominio ajeno. Los nombres los genera el sistema, asi que alcanza con
 * generarlos asi.
 */
function nombreDeVm (sesion) {
  return `cb-${sesion.id}`
}

/**
 * Las imagenes que una clase puede ofrecer.
 *
 * La columna se elige por la clave de la clase: `gratis` mira `en_gratis` y
 * cualquier otra mira `en_paga`. No es un `switch` con dos casos porque el
 * default correcto para una clase nueva es el mas restrictivo --- ofrecerle lo
 * pago --- y no el mas abierto.
 */
function columnaDe (clave) {
  return clave === 'gratis' ? 'en_gratis' : 'en_paga'
}

async function imagenesDeLaClase (clave, trx = db) {
  return trx('os_templates')
    .where({ enabled: true })
    .where(columnaDe(clave), true)
    .orderBy('id')
}

/** Una imagen concreta si se pidio, o la primera disponible si no. */
async function imagenParaLaClase (clave, templateId, trx = db) {
  // El tamaño de la clase, que es con lo que se va a crear la VM. Se lee aca y
  // no se recibe para que la compuerta sea UNA sola: quien elige la imagen es el
  // unico que puede saber si esa imagen entra.
  const clase = await trx('clases_de_servicio').where({ clave }).first()

  const q = trx('os_templates').where({ enabled: true }).where(columnaDe(clave), true)
  if (templateId) q.where('os_templates.id', templateId)

  // Y que ADEMAS quepa. Una plantilla se publica con los minimos del disco y la
  // memoria de la VM de la que salio --- 80 GB y 8 GB en la que destapo esto ---
  // y la clase gratis reparte 20 y 2. Sin este filtro la imagen se ofrece igual,
  // el pedido entra a la cola, `createVm` la rechaza con «disk_gb debe ser >= 80
  // para esta plantilla», la sesion vuelve a la cola, y el cliente mira «en cola:
  // 1» para siempre: el error vive en el log del servidor y nadie se lo cuenta.
  //
  // Es el mismo argumento que ya esta escrito unas lineas mas arriba para las
  // marcas `en_gratis`/`en_paga`, aplicado a la otra mitad de la pregunta. Aquel
  // dice QUE imagenes se ofrecen; esta, cuales de esas se pueden entregar.
  if (clase) {
    q.where('min_disk_gb', '<=', clase.disco_gb)
     .where('min_memory_mb', '<=', clase.memoria_mb)
  }

  return q.orderBy('id').first()
}

/**
 * Termina una sesion.
 *
 * `devolver` es lo que separa las dos salidas: verdadero cuando el usuario
 * aprieta el boton, falso cuando se le acabo el tiempo o se fue. Y aun con
 * `devolver`, la clase manda: en gratis no se acredita nada nunca.
 */
async function terminar (sesionId, { motivo = 'terminada', devolver = false } = {}) {
  const sesion = await db('sesiones').where({ id: sesionId }).first()
  if (!sesion || sesion.estado === 'terminada') return null
  const clase = await claseDe(sesion)

  // La maquina primero: si esto falla, la sesion NO se marca terminada y el
  // barrido lo reintenta. Al reves quedaria una VM viva que ya nadie mira.
  if (sesion.vm_id) {
    const vm = await db('vms').where({ id: sesion.vm_id }).first()
    if (vm) await vmProvisioning.deleteVm(vm)
  }
  // Cortar las consolas abiertas: el ticket dura poco, pero un WebSocket ya
  // conectado sobrevive a la baja de la fila.
  consoleTickets.revokeForUser(sesion.user_id)

  const sobrantes = devolver && clase.acredita_sobrante ? minutosSobrantes(sesion) : 0

  await db.transaction(async (trx) => {
    if (sobrantes > 0) {
      await trx('users').where({ id: sesion.user_id }).increment('minutos', sobrantes)
    }
    await trx('sesiones').where({ id: sesion.id }).update({
      estado: 'terminada',
      motivo_fin: motivo,
      minutos_devueltos: sobrantes,
      vm_id: null,
      terminada_at: trx.fn.now(),
      updated_at: trx.fn.now()
    })
  })

  // Se libero un lugar: si hay alguien esperando en esa clase, le toca.
  entregarSiguiente(clase.clave).catch((err) =>
    console.error(`[cola] no se pudo entregar la siguiente de ${clase.clave}: ${err.message}`))

  return db('sesiones').where({ id: sesion.id }).first()
}

/**
 * Lo que queda sin gastar, en minutos.
 *
 * Se calcula contra `vence_at` y no contra los minutos asignados menos el
 * tiempo transcurrido: son lo mismo cuando nadie extendio, y cuando alguien
 * extendio el unico dato correcto es el vencimiento.
 */
function minutosSobrantes (sesion) {
  // Una sesion sin cargo no devuelve nada: no se le descontaron minutos del
  // banco mientras estuvo congelada, asi que no hay sobrante que acreditar.
  // Devolver algo aca seria FABRICAR tiempo a partir de un regalo.
  if (sesion.sin_cargo) return 0
  if (!sesion.vence_at) return 0
  const restanMs = new Date(sesion.vence_at).getTime() - Date.now()
  return Math.max(0, Math.round((restanMs / 60000) * 10000) / 10000)
}

/**
 * Suma minutos del banco a una sesion viva.
 *
 * Solo en las clases que lo permiten. En gratis no se extiende, y ahi esta el
 * momento de venta del ciber: a los quince minutos, o paga y sigue en la MISMA
 * maquina con todo abierto, o vuelve a la fila y empieza de cero.
 */
async function extender (sesionId, minutos) {
  if (!(minutos > 0)) throw ApiError.badRequest('Los minutos tienen que ser un número positivo')

  return db.transaction(async (trx) => {
    const sesion = await trx('sesiones').where({ id: sesionId }).forUpdate().first()
    if (!sesion || sesion.estado !== 'activa') throw ApiError.conflict('La sesión no está activa')
    const clase = await claseDe(sesion, trx)
    if (!clase.permite_extender) {
      throw ApiError.badRequest('Esta sesión no se puede extender: cargá tiempo y pedí una nueva máquina')
    }

    const usuario = await trx('users').where({ id: sesion.user_id }).forUpdate().first()
    if (Number(usuario.minutos) < minutos) throw ApiError.badRequest('No te alcanzan los minutos')

    await trx('users').where({ id: usuario.id }).decrement('minutos', minutos)
    await trx('sesiones').where({ id: sesion.id }).update({
      minutos_asignados: Number(sesion.minutos_asignados) + minutos,
      vence_at: trx.raw('DATE_ADD(vence_at, INTERVAL ? SECOND)', [Math.round(minutos * 60)]),
      updated_at: trx.fn.now()
    })
    return trx('sesiones').where({ id: sesion.id }).first()
  })
}

/**
 * Prende o apaga el «sin cargo» de una sesion viva.
 *
 * Es reversible A PROPOSITO, y es todo el punto: `vence_at` no se toca nunca.
 * Prendido, el barrido saltea la sesion y la maquina no vence; apagado, vuelve
 * la fecha que siempre estuvo ahi y el barrido hace lo que hubiera hecho --- si
 * ya paso, la termina en la pasada siguiente.
 *
 * Y si al quitarlo la fecha guardada ya paso, la sesion se termina EN EL ACTO,
 * no en el barrido. Esperar hasta un minuto seria dejar corriendo una maquina
 * que el administrador acaba de decidir que no corre mas --- y ese minuto, con
 * alguien adentro, alcanza para guardar lo que estaba haciendo o para no
 * entender por que la pantalla se apago sola despues. Se corta y se dice.
 */
async function ponerSinCargo (sesionId, { activo, actorId, motivo = null }) {
  const sesion = await db('sesiones').where({ id: sesionId }).first()
  if (!sesion) throw ApiError.notFound(`No existe la sesión ${sesionId}`)
  if (!['activa', 'preparando', 'en_cola'].includes(sesion.estado)) {
    throw ApiError.conflict('La sesión ya terminó')
  }

  await db('sesiones').where({ id: sesionId }).update(activo
    ? { sin_cargo: true, sin_cargo_por: actorId, sin_cargo_desde: db.fn.now(), sin_cargo_motivo: motivo, updated_at: db.fn.now() }
    // Se limpia todo el juego: dejar el motivo de un beneficio que ya no esta es
    // dejar una pantalla que dice que sigue.
    : { sin_cargo: false, sin_cargo_por: null, sin_cargo_desde: null, sin_cargo_motivo: null, updated_at: db.fn.now() })

  const fresca = await db('sesiones').where({ id: sesionId }).first()
  const yaVencida = Boolean(fresca.vence_at && new Date(fresca.vence_at).getTime() <= Date.now())

  // El corte inmediato. `devolver: false` porque el tiempo que se estaba usando
  // era regalado: no hay minutos pagos que acreditar --- devolverlos seria
  // fabricar tiempo canjeable a partir de un beneficio que se acaba de quitar.
  let terminada = false
  if (!activo && yaVencida) {
    await terminar(sesionId, { motivo: 'sin_tiempo', devolver: false })
    terminada = true
  }

  return {
    sesion: terminada ? await db('sesiones').where({ id: sesionId }).first() : fresca,
    yaVencida,
    terminada
  }
}

/** El latido de la consola. Lo llama el barrido de WebSockets. */
async function tocar (sesionId) {
  await db('sesiones').where({ id: sesionId, estado: 'activa' })
    .update({ visto_at: db.fn.now() })
}

/**
 * El barrido: vence lo vencido y recoge lo abandonado.
 *
 * Corre cada minuto. Dos reglas, y la segunda solo se aplica a las gratis:
 *
 *  1. `vence_at` pasado -> se termina, sin devolver nada. Se le acabo el tiempo.
 *  2. Sesion GRATIS sin latido hace mas de la gracia -> se termina. Alguien la
 *     esta esperando.
 */
async function barrer () {
  // `sin_cargo` deja la sesion afuera de las DOS reglas, y de las dos a
  // proposito: una maquina regalada tampoco se recoge por estar sin latido ---
  // el sentido de regalarla es que siga ahi cuando la persona vuelva.
  //
  // Se filtra por la marca y NO por `vence_at`, que sigue guardado y sin tocar.
  // Apagar la marca devuelve la fecha original, y si ya paso, el proximo barrido
  // --- un minuto despues --- termina la sesion. Eso es exactamente lo que se
  // quiere: sacar el beneficio hace lo que hubiera pasado sin el.
  const vencidas = await db('sesiones')
    .whereIn('estado', ['activa', 'preparando'])
    .where('sin_cargo', false)
    .whereNotNull('vence_at')
    .where('vence_at', '<', db.fn.now())
    .pluck('id')

  const abandonadas = await db('sesiones')
    .join('clases_de_servicio', 'clases_de_servicio.id', 'sesiones.clase_id')
    .where('sesiones.estado', 'activa')
    .where('sesiones.sin_cargo', false)
    .where('clases_de_servicio.acredita_sobrante', false)
    .whereNotNull('sesiones.visto_at')
    .where('sesiones.visto_at', '<', db.raw('DATE_SUB(NOW(), INTERVAL ? SECOND)', [GRACIA_GRATIS_MS / 1000]))
    .pluck('sesiones.id')

  const resultado = { vencidas: 0, abandonadas: 0 }
  for (const id of vencidas) {
    await terminar(id, { motivo: 'sin_tiempo', devolver: false })
      .then(() => { resultado.vencidas++ })
      .catch((err) => console.error(`[sesion ${id}] no se pudo vencer: ${err.message}`))
  }
  for (const id of abandonadas) {
    if (vencidas.includes(id)) continue
    await terminar(id, { motivo: 'abandonada', devolver: false })
      .then(() => { resultado.abandonadas++ })
      .catch((err) => console.error(`[sesion ${id}] no se pudo recoger: ${err.message}`))
  }

  // Y despues de liberar, se entrega lo que estaba esperando.
  for (const clave of ['paga', 'gratis']) {
    let entregada
    do { entregada = await entregarSiguiente(clave) } while (entregada)
  }
  return resultado
}

module.exports = {
  pedir,
  entregar,
  entregarSiguiente,
  terminar,
  extender,
  tocar,
  barrer,
  sesionViva,
  minutosSobrantes,
  ponerSinCargo,
  minutosParaLaSesion,
  nombreDeVm,
  imagenesDeLaClase,
  imagenParaLaClase,
  VIVAS,
  GRACIA_GRATIS_MS
}
