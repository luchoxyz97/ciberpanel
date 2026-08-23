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
 *
 * ------------------------------------------------------------------------
 * Y CUANDO LLEGA A CERO, SE CORTA AHI. NO EN LA PROXIMA PASADA.
 * ------------------------------------------------------------------------
 *
 * El barrido de `server.js` pasa cada sesenta segundos, y durante mucho tiempo
 * fue lo unico que vencia sesiones. Eso significa que una sesion de quince
 * minutos duraba entre quince y dieciseis, y cual de los dos era cuestion de
 * suerte. En un ciber ese minuto extra es gratis para el que lo recibe y se lo
 * saca al que espera en la cola.
 *
 * Ahora cada sesion viva lleva su propio despertador puesto a la hora exacta de
 * su `vence_at` (`programarCorte`). El barrido sigue existiendo y no sobra: es
 * la red que agarra lo que el despertador no puede: un reinicio del backend, una
 * fila que cambio por afuera, o una sesion abandonada --- que no vence por reloj
 * sino por falta de latido ---. Pero en el caso normal, el que corta es el
 * despertador, y corta al segundo.
 */

/** Estados en los que la sesion todavia le importa a alguien. */
const VIVAS = ['en_cola', 'preparando', 'activa']

/**
 * Un despertador por sesion viva, puesto a la hora exacta de su vencimiento.
 *
 * Vive en memoria del proceso a proposito, y no en una tabla: es una CACHE de
 * algo que ya esta escrito en `vence_at`. Si el proceso se reinicia se pierden
 * todos, y no pasa nada --- `rearmarCortes()` los vuelve a poner al arrancar, y
 * mientras tanto el barrido de cada minuto cubre el hueco ---.
 */
const despertadores = new Map()

/**
 * `setTimeout` no acepta cualquier numero: por encima de 2^31-1 ms el motor lo
 * desborda a un entero de 32 bits y el temporizador dispara EN EL ACTO. Ninguna
 * sesion dura veinticuatro dias, pero una fecha corrupta en la base si podria
 * pedirlo, y el sintoma seria una sesion que se corta sola apenas se entrega.
 */
const TOPE_DE_ESPERA_MS = 2 ** 31 - 1

function olvidarCorte (sesionId) {
  const t = despertadores.get(Number(sesionId))
  if (t) { clearTimeout(t); despertadores.delete(Number(sesionId)) }
}

/**
 * Pone (o repone) el despertador de una sesion.
 *
 * Idempotente: llamarlo dos veces deja UN solo temporizador. Lo llaman los tres
 * lugares que pueden mover el vencimiento --- entregar, extender y quitar el
 * «sin cargo» --- y `rearmarCortes` al arrancar.
 */
function programarCorte (sesion) {
  if (!sesion || !sesion.id) return
  const id = Number(sesion.id)
  olvidarCorte(id)

  const espera = esperaHastaElCorte(sesion)
  if (espera === null) return

  const t = setTimeout(() => { dispararCorte(id) }, espera)
  // Sin `unref`: mientras haya una sesion corriendo, este temporizador es una
  // razon legitima para que el proceso siga vivo.
  despertadores.set(id, t)
}

/**
 * Cuantos milisegundos hay que esperar para cortar esta sesion, o `null` si no
 * hay corte que programar.
 *
 * Esta aparte, pura y exportada, porque es la unica parte de todo esto que se
 * puede probar sin destruir una maquina de verdad: `programarCorte` arma un
 * temporizador y `dispararCorte` llama a `terminar`, que borra discos.
 *
 * Casos que devuelven `null`, y ninguno es un error:
 *   - `en_cola`      todavia no tiene maquina; el reloj arranca al entregarla.
 *   - `terminada`    ya paso.
 *   - `sin_cargo`    un administrador decidio que esta no vence.
 *   - sin `vence_at` no hay de donde sacar la hora.
 *   - fecha ilegible una fila corrupta no puede convertirse en un `setTimeout`
 *                    con `NaN`, que dispara EN EL ACTO.
 *
 * Un vencimiento ya pasado devuelve 0, no `null`: hay que cortar, y ya.
 */
function esperaHastaElCorte (sesion, ahora = Date.now()) {
  if (!sesion) return null
  if (sesion.sin_cargo) return null
  if (!['activa', 'preparando'].includes(sesion.estado)) return null
  if (!sesion.vence_at) return null

  const faltan = new Date(sesion.vence_at).getTime() - ahora
  if (!Number.isFinite(faltan)) return null

  return Math.min(Math.max(faltan, 0), TOPE_DE_ESPERA_MS)
}

/**
 * Lo que hace el despertador al sonar.
 *
 * Vuelve a LEER la fila antes de cortar y no confia en lo que sabia al armarse:
 * entre que se puso y que sono pudieron extenderla, regalarsela, o terminarla
 * desde el boton. Cortar por lo que era verdad hace quince minutos seria
 * destruir la maquina de alguien que acaba de pagar mas tiempo.
 */
async function dispararCorte (sesionId) {
  despertadores.delete(Number(sesionId))
  try {
    const sesion = await db('sesiones').where({ id: sesionId }).first()
    if (!sesion) return
    if (!['activa', 'preparando'].includes(sesion.estado)) return
    if (sesion.sin_cargo) return
    if (!sesion.vence_at) return

    // Todavia le queda: alguien la extendio despues de que se armo esto. Se
    // reprograma para la fecha nueva en vez de cortar.
    if (new Date(sesion.vence_at).getTime() > Date.now()) return programarCorte(sesion)

    await terminar(sesion.id, { motivo: 'sin_tiempo', devolver: false })
    console.log(`[sesion ${sesionId}] se acabo el tiempo: maquina destruida`)
  } catch (err) {
    // No se relanza: esto corre suelto, sin nadie que lo espere. Y no se
    // reprograma tampoco, porque si fallo por algo de fondo --- libvirt caido ---
    // reintentar cada cero milisegundos seria peor. El barrido del minuto lo
    // vuelve a intentar.
    console.error(`[sesion ${sesionId}] no se pudo cortar al vencer: ${err.message}`)
  }
}

/**
 * Vuelve a poner todos los despertadores. Lo llama `server.js` al arrancar.
 *
 * Las que ya vencieron mientras el proceso estaba caido disparan con 0 ms, o
 * sea en el siguiente turno del bucle de eventos: no hay que esperar al barrido.
 */
async function rearmarCortes () {
  const vivas = await db('sesiones')
    .whereIn('estado', ['activa', 'preparando'])
    .where('sin_cargo', false)
    .whereNotNull('vence_at')
    .select('id', 'estado', 'vence_at', 'sin_cargo')

  for (const sesion of vivas) programarCorte(sesion)
  return vivas.length
}

/**
 * Cuanto se espera antes de destruir la maquina de alguien que se desconecto.
 *
 * Solo aplica a las sesiones SIN tiempo pagado --- las gratis. Una sesion paga no
 * necesita gracia: su maquina es suya hasta que se le acabe el reloj, se haya ido
 * o no. Para la gratis el criterio es el opuesto y por un motivo concreto: hay
 * alguien en la cola esperando ese lugar, y guardarle la maquina a quien se fue
 * es quitarsela a quien esta.
 */
/**
 * El respaldo de la gracia, en minutos, para cuando la clase no la declare.
 *
 * Ya no manda: manda `clases_de_servicio.gracia_minutos`, que se edita desde el
 * panel. Esto queda como piso de una fila vieja o incompleta, y con el valor que
 * de verdad sirve --- tres minutos no alcanzan ni para que arranque Windows ---.
 */
const GRACIA_MINUTOS_POR_OMISION = 10

async function claseDe (sesion, trx = db) {
  return trx('clases_de_servicio').where({ id: sesion.clase_id }).first()
}

/**
 * ¿Esta clase se paga con el saldo del usuario?
 *
 * ------------------------------------------------------------------------
 * ES LA LINEA QUE SEPARA LAS DOS LOGICAS
 * ------------------------------------------------------------------------
 *
 * Hay dos maneras de financiar una sesion y no se parecen en nada:
 *
 *   POR CLASE   `minutos_por_sesion > 0`. La sesion dura lo que dice la clase,
 *               siempre lo mismo, y el BANCO DEL USUARIO NO SE TOCA --- ni para
 *               descontar ni para acreditar ---. Es la gratis: se reinicia cada
 *               vez, no se acumula.
 *
 *   POR SALDO   `minutos_por_sesion = 0`. La sesion dura lo que el usuario tenga
 *               comprado, se le DESCUENTA al entregarle la maquina, y lo que no
 *               use vuelve al terminar. Es la paga.
 *
 * Preguntarlo por esta funcion y no por `clave === 'paga'` es lo que hace que
 * una clase nueva --- una promocional, una de empresa --- caiga sola del lado
 * correcto segun como se la configure, sin tocar este archivo.
 */
/**
 * «a las 19:40» o «mañana a las 08:15», que es como lo diria alguien.
 *
 * Una fecha ISO en un cartel de error hace que el cliente tenga que calcular
 * cuanto falta; un horario no. Y si cae en otro dia hay que decirlo, porque
 * «a las 08:15» a las nueve de la noche se lee como que ya paso.
 */
function cuandoSeLibera (fecha) {
  const hora = fecha.toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })
  const hoy = new Date()
  const mismoDia = fecha.getDate() === hoy.getDate() && fecha.getMonth() === hoy.getMonth()
  return mismoDia ? `a las ${hora}` : `mañana a las ${hora}`
}

function seFinanciaConSaldo (clase) {
  return !(Number(clase.minutos_por_sesion) > 0)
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
 * Cuantas sesiones de esta clase pidio la cuenta en las ultimas 24 horas, y
 * cuando se le libera la siguiente.
 *
 * ------------------------------------------------------------------------
 * VENTANA MOVIL Y NO DIA CALENDARIO
 * ------------------------------------------------------------------------
 *
 * «Dos por dia» contra el calendario se saltea solo: dos a las once de la noche
 * y dos a las doce y cinco son cuatro sesiones en una hora. La ventana movil no
 * tiene medianoche que esperar, asi que no hay nada que cronometrar --- y el
 * limite dice lo que parece decir ---.
 *
 * ------------------------------------------------------------------------
 * QUE CUENTA
 * ------------------------------------------------------------------------
 *
 * Las que **llegaron a entregar una maquina** (`entregada_at`) y las que estan
 * vivas ahora mismo --- una en cola todavia no dio nada, pero va a dar ---.
 * Una que se pidio y se cancelo antes de que hubiera turno no gasto nada del
 * ciber, y hacerla contar castigaria a quien se arrepintio de esperar.
 *
 * Las `sin_cargo` NO cuentan. Esa marca la pone quien administra, casi siempre
 * porque algo salio mal y le regala el rato; descontarle el cupo del dia por
 * una sesion que le regalaron seria cobrarle dos veces la misma falla.
 */
async function pedidasHoy (userId, clase, trx = db) {
  const claseId = clase.id
  /*
    LA VENTANA ARRANCA DONDE ARRANCA LA REGLA.

    Un tope recien encendido mira 24 horas que ya estaban llenas, asi que su
    primer efecto seria trabar a quien pidio sesiones cuando el limite no
    existia. Eso no frena a nadie: castiga por lo de antes.

    `max_por_dia_desde` es el momento en que se encendio o se cambio el numero.
    A las 24 horas la deja de ganar el reloj movil y esto vuelve a ser una
    ventana comun.
  */
  const movil = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const activado = clase.max_por_dia_desde ? new Date(clase.max_por_dia_desde) : null
  const desde = activado && activado > movil ? activado : movil
  const filas = await trx('sesiones')
    .where({ user_id: userId, clase_id: claseId })
    .where('sesiones.sin_cargo', false)
    .where('solicitada_at', '>=', desde)
    .where((q) => q.whereNotNull('entregada_at').orWhereIn('estado', VIVAS))
    .orderBy('solicitada_at')
    .select('solicitada_at')

  return {
    cuantas: filas.length,
    // La mas vieja de la ventana es la que primero sale de ella, asi que ese
    // es el momento exacto en que se libera un lugar. Sin esto el mensaje es
    // una puerta cerrada sin horario: «volve mas tarde» manda a probar de nuevo
    // cada cinco minutos.
    // `libera_en` y no `liberaEn`: esto sale tal cual por la API, al lado de
    // `minutos_gratis` y `en_gratis`. Una sola clave en camelCase en un cuerpo
    // que es todo snake_case llega a la pantalla como `undefined` y no rompe
    // nada visible --- el cartel se dibuja sin la hora ---, que es la peor forma
    // de estar mal.
    libera_en: filas.length ? new Date(new Date(filas[0].solicitada_at).getTime() + 24 * 60 * 60 * 1000) : null
  }
}

/**
 * Lo que le queda a una cuenta en la clase, o `null` si la clase no tiene tope.
 *
 * Lo usa la pantalla para poder DECIRLO antes de que el cliente pida --- que es
 * la diferencia entre un limite y una sorpresa ---.
 */
async function cupoDelDia (userId, clase, trx = db) {
  const tope = Number(clase.max_por_dia) || 0
  if (tope <= 0) return null
  const { cuantas, libera_en: liberaEn } = await pedidasHoy(userId, clase, trx)
  return { tope, usadas: cuantas, quedan: Math.max(0, tope - cuantas), libera_en: liberaEn }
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

    /*
      EL TOPE DIARIO, ANTES DE MIRAR EL SALDO Y ANTES DE ELEGIR IMAGEN.

      Va primero porque es la unica comprobacion cuya respuesta no depende de
      nada de lo que venga despues: si ya uso el cupo, da igual que tenga saldo,
      que haya lugar en el presupuesto o que la plantilla exista.

      Sobre la clase paga el tope normalmente esta en cero --- sin limite ---,
      y tiene que poder estarlo: ahi el freno ya lo puso el cliente cuando pago.
      Pero la columna es de la clase y no de la gratis, asi que si alguien
      decide limitar tambien la paga, esto lo respeta sin tocar una linea.
    */
    const cupo = await cupoDelDia(userId, filaClase, trx)
    if (cupo && cupo.quedan <= 0) {
      throw ApiError.tooManyRequests(
        (cupo.tope === 1
          ? `Ya usaste la sesión de hoy del plan ${filaClase.nombre}.`
          : `Ya usaste las ${cupo.tope} sesiones de hoy del plan ${filaClase.nombre}.`) +
        (cupo.libera_en ? ` Vas a poder pedir otra ${cuandoSeLibera(cupo.libera_en)}.` : '') +
        (seFinanciaConSaldo(filaClase) ? '' : ' Si necesitás seguir ahora, cargá tiempo.'),
        { tope: cupo.tope, libera_en: cupo.libera_en }
      )
    }

    /*
      TENER SALDO NO TE SACA LA SESION GRATIS.

      Antes la clase se DEDUCIA del saldo --- «si tiene minutos es paga» --- asi
      que quien tenia tiempo comprado no podia pedir una gratis ni queriendo: el
      sistema elegia por el y le cobraba. Eso es lo que hizo que una sesion de
      prueba descontara minutos que el usuario nunca habia decidido gastar.

      La regla es del cliente y no nuestra: **solo se descuenta si eligio pagar**.
      Elegir la gratis es siempre posible mientras la clase este habilitada, y
      elegir la paga exige tener saldo --- eso lo comprueba el `minutos <= 0` de
      abajo, porque en la paga los minutos de la sesion SON el saldo ---.
    */
    const minutos = minutosParaLaSesion(filaClase, usuario)
    if (minutos <= 0) {
      /*
        403 Y NO 400, Y LA DIFERENCIA IMPORTA.

        El pedido esta bien formado: la clase existe, la plantilla existe, el
        cliente esta identificado. Lo que pasa es que NO PUEDE usar el saldo,
        porque no tiene. Eso es «prohibido», no «mal escrito» --- y es lo que
        deja que la pantalla lo trate como lo que es: una opcion que no se le
        muestra a quien no acumulo saldo pago, y que el servidor rechaza igual
        si alguien la manda a mano.

        Sobre la clase gratis esto tambien puede saltar, y ahi el mensaje
        distinto no es cosmetico: en la gratis no hay saldo que cargar, lo que
        hay es un tope en cero puesto desde «Topes».
      */
      throw seFinanciaConSaldo(filaClase)
        ? ApiError.forbidden('No te queda saldo. Cargá tiempo para usar esta opción.')
        : ApiError.forbidden('La sesión gratis está en cero minutos. Avisale a quien administra el ciber.')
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

  /*
    SE PREGUNTA POR EL TAMAÑO QUE ESTA SESION VA A OCUPAR, no por uno nominal.

    `hayLugar(clave)` sin segundo argumento evalua contra `TAMANIO_NOMINAL`
    --- 2 vCPU y 2048 MB ---, que era el tamaño de la clase el dia que se
    escribio y hoy es LA MITAD de lo que reparte la gratis. Desde que cada
    plantilla puede tener su plan, ese numero fijo no se parece a nada.

    El efecto no se ve hasta que muerde: el tope de sesiones corta antes que el
    de memoria en la configuracion de hoy, asi que la cuenta equivocada no
    cambia ninguna decision. Basta subir `max_sesiones`, o darle 8 GB a una
    imagen, para que la clase deje entrar sesiones que no entran y el host se
    quede sin memoria --- y eso no falla en el panel, falla adentro de QEMU ---.

    El tamaño sale del mismo lugar del que lo va a sacar `entregar` unas lineas
    mas abajo, que es lo unico que garantiza que las dos cuentas coincidan.
  */
  const clase = await claseDe(siguiente)
  const pedido = await presupuesto.tamanioPara(clase, siguiente.template_id)
  const { entra } = await presupuesto.hayLugar(clave, pedido)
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

  // El tamaño sale del PLAN de esta plantilla en esta clase, y solo cae al de
  // la clase cuando no hay plan cargado. Un Windows 11 y un XFCE sobre Debian
  // no necesitan lo mismo, y meterlos en el mismo molde deja a uno sin arrancar
  // o al otro con hierro del host de sobra.
  const tamanio = await presupuesto.tamanioPara(clase, sesion.template_id)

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

    /*
      EL DESCUENTO VA ACA, Y ANTES NO ESTABA EN NINGUN LADO.

      La clase paga toma como reloj el saldo entero del usuario, y ese saldo NO
      se descontaba nunca: ni al pedir la maquina ni al entregarla. Lo unico que
      tocaba el banco era el `terminar`, que ACREDITA lo que sobro. O sea que
      cada sesion paga terminada a mano SUMABA minutos sobre un saldo intacto.

      Medido sobre la sesion 9 el 2026-08-23: saldo 15, quince minutos de reloj,
      once usados, y al terminar el saldo quedo en 19,09. La maquina fabricaba
      tiempo canjeable a razon de lo que el cliente NO usaba.

      Se descuenta al ENTREGAR y no al pedir porque entre una cosa y la otra
      esta la cola: una sesion que espera turno todavia no gasto nada, y si el
      alta falla vuelve a la fila sin haberle cobrado a nadie.

      Y se relee el saldo con `forUpdate` en vez de usar `minutos_asignados`:
      entre que se pidio la maquina y que toco el turno pudo entrar un pago, y
      el reloj tiene que valer lo que el usuario tiene AHORA. Es tambien lo que
      evita que dos procesos entreguen dos sesiones contra el mismo saldo.
    */
    const claseDeLaSesion = await claseDe(sesion)
    const entregada = await db.transaction(async (trx) => {
      let minutos = Number(sesion.minutos_asignados)

      if (seFinanciaConSaldo(claseDeLaSesion)) {
        const cuenta = await trx('users').where({ id: sesion.user_id }).forUpdate().first()
        minutos = Number(cuenta.minutos) || 0
        if (minutos > 0) {
          await trx('users').where({ id: sesion.user_id }).decrement('minutos', minutos)
        }
      }

      const vence = new Date(Date.now() + minutos * 60 * 1000)
      await trx('sesiones').where({ id: sesion.id }).update({
        estado: 'activa',
        vm_id: row.id,
        vm_nombre: row.name,
        usuario,
        password,
        // Se reescribe con lo que de verdad se cobro. Si no, la pantalla diria
        // una cosa y el reloj otra.
        minutos_asignados: minutos,
        entregada_at: trx.fn.now(),
        visto_at: trx.fn.now(),
        vence_at: vence,
        updated_at: trx.fn.now()
      })
      return trx('sesiones').where({ id: sesion.id }).first()
    })
    programarCorte(entregada)
    return entregada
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

/**
 * El catalogo COMPLETO, con en que clase se puede usar cada imagen.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON `imagenesDeLaClase`
 * ------------------------------------------------------------------------
 *
 * La pantalla de eleccion pedia las imagenes de UNA clase, y la clase la
 * deducia del saldo: sin saldo, las de `gratis`. El efecto es el que se
 * reporto: al marcar las plantillas de Windows como «solo paga», DESAPARECIERON
 * de la pantalla principal para todo el mundo que no tuviera saldo --- que es
 * justamente a quien habria que mostrarle que existen ---.
 *
 * Un ciber que esconde lo que vende no vende. Lo que corresponde es listarlas
 * todas y decir cuales entran en cada plan: el sistema se ve, y al lado dice
 * con que se puede prender. La compuerta no se mueve --- `pedir` sigue
 * validando ---; lo que cambia es que el cliente puede VER lo que no le alcanza,
 * que es la mitad del negocio.
 *
 * ------------------------------------------------------------------------
 * «SE OFRECE» Y «ENTRA» SON DOS PREGUNTAS
 * ------------------------------------------------------------------------
 *
 * Una imagen puede estar marcada `en_gratis` y aun asi no caber en la clase
 * gratis, porque se publico con minimos mas grandes que lo que esa clase
 * reparte. Ese caso ya lo contempla `imagenParaLaClase` al entregar; aca se
 * contempla igual, porque anunciar una imagen que despues va a dar 409 es peor
 * que no anunciarla.
 */
async function catalogoOfrecido (trx = db) {
  const [imagenes, clases] = await Promise.all([
    trx('os_templates').where({ enabled: true }).orderBy('id'),
    trx('clases_de_servicio').whereIn('clave', ['gratis', 'paga'])
  ])
  const porClave = new Map(clases.map((c) => [c.clave, c]))

  // El tamaño de cada imagen en cada clase: el plan si esta cargado, y si no el
  // de la clase. Es lo mismo que decide `imagenParaLaClase` al entregar, y
  // tiene que serlo --- si la pantalla anuncia un tamaño y la entrega usa otro,
  // uno de los dos miente ---.
  const planes = {}
  for (const clave of ['gratis', 'paga']) {
    const clase = porClave.get(clave)
    planes[clave] = {
      base: presupuesto.tamanioDe(clase),
      porPlantilla: clase ? await presupuesto.planesDeLaClase(clase.id, trx) : new Map()
    }
  }
  const tamanioDe = (img, clave) => planes[clave].porPlantilla.get(img.id) || planes[clave].base

  const cabe = (img, clave) => {
    const clase = porClave.get(clave)
    if (!clase || !clase.enabled) return false
    const t = tamanioDe(img, clave)
    return img.min_disk_gb <= t.disco_gb && img.min_memory_mb <= t.memoria_mb
  }

  return imagenes
    .map((img) => ({
      ...img,
      en_gratis_ok: Boolean(img.en_gratis) && cabe(img, 'gratis'),
      en_paga_ok: Boolean(img.en_paga) && cabe(img, 'paga'),
      tamanio_gratis: tamanioDe(img, 'gratis'),
      tamanio_paga: tamanioDe(img, 'paga')
    }))
    // Una imagen que no entra en ninguna de las dos no se ofrece: mostrarla
    // seria mostrar algo que ningun boton puede prender.
    .filter((img) => img.en_gratis_ok || img.en_paga_ok)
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
  //
  // Y el tamaño con el que se compara es el del PLAN de cada plantilla, no el
  // de la clase: con planes cargados, «entra» se pregunta imagen por imagen. Se
  // filtra en JS y no en SQL porque el tamaño de cada fila depende de otra
  // tabla; son un puñado de plantillas y la consulta ya esta hecha.
  const candidatas = await q.orderBy('id')
  if (!clase) return candidatas[0] || null

  const planes = await presupuesto.planesDeLaClase(clase.id, trx)
  const base = presupuesto.tamanioDe(clase)
  return candidatas.find((img) => {
    const t = planes.get(img.id) || base
    return img.min_disk_gb <= t.disco_gb && img.min_memory_mb <= t.memoria_mb
  }) || null
}

/**
 * Termina una sesion.
 *
 * `devolver` es lo que separa las dos salidas: verdadero cuando el usuario
 * aprieta el boton, falso cuando se le acabo el tiempo o se fue. Y aun con
 * `devolver`, la clase manda: en gratis no se acredita nada nunca.
 */
async function terminar (sesionId, { motivo = 'terminada', devolver = false } = {}) {
  // Lo primero, y antes de cualquier `await`: un despertador que suene sobre una
  // sesion que se esta terminando no rompe nada --- `dispararCorte` relee y se va
  // --- pero deja un temporizador colgado por sesion terminada.
  olvidarCorte(sesionId)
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
 *
 * ------------------------------------------------------------------------
 * EL TECHO NO ES PARANOIA: ESTO YA FABRICO TIEMPO UNA VEZ
 * ------------------------------------------------------------------------
 *
 * `vence_at` es un dato guardado, y un dato guardado puede estar mal. El
 * 2026-08-22 lo estaba: el huso de la conexion a MySQL lo dejaba tres horas
 * adelantado (ver `knexfile.js`). Cuando el usuario apreto «terminar» sobre la
 * sesion 8 --- quince minutos vendidos, cincuenta y cinco usados --- esta cuenta
 * dio 140 minutos de sobrante y el panel se los acredito al banco. Tiempo
 * canjeable, salido de la nada, por una fecha mal guardada.
 *
 * El techo es una VERDAD del negocio y no una defensa contra ese bug en
 * particular: **de una sesion no puede volver mas tiempo del que se le asigno**.
 * Con el, aquel dia el dano habria sido devolver 15 minutos de mas en vez de
 * 140, y con `vence_at` bien no cambia absolutamente nada --- el restante nunca
 * supera lo asignado ---.
 *
 * Lo que este techo NO hace es avisar. Si algun dia recorta de verdad, hay una
 * fecha mal guardada en algun lado y eso hay que ir a mirarlo, no taparlo: por
 * eso queda dicho en el log.
 */
function minutosSobrantes (sesion) {
  // Una sesion sin cargo no devuelve nada ACA: lo que le quedaba ya se le
  // acredito en el momento en que se prendio el regalo (ver `ponerSinCargo`),
  // que es cuando la persona dejo de pagar. Acreditarlo otra vez al terminar
  // seria devolverle lo mismo dos veces.
  if (sesion.sin_cargo) return 0
  if (!sesion.vence_at) return 0

  const restanMs = new Date(sesion.vence_at).getTime() - Date.now()
  if (!Number.isFinite(restanMs)) return 0

  const restante = Math.max(0, Math.round((restanMs / 60000) * 10000) / 10000)
  const asignados = Number(sesion.minutos_asignados) || 0
  if (restante > asignados) {
    console.error(
      `[sesion ${sesion.id}] el sobrante calculado (${restante} min) supera los minutos asignados ` +
      `(${asignados}): vence_at=${sesion.vence_at} esta mal guardado. Se acreditan ${asignados}.`
    )
    return asignados
  }
  return restante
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
    const extendida = await trx('sesiones').where({ id: sesion.id }).first()
    // El despertador se corre a la fecha nueva. Sin esto, el que ya estaba
    // puesto sonaria a la hora VIEJA; no destruiria nada --- `dispararCorte`
    // relee la fila y ve que todavia le queda --- pero la sesion se quedaria sin
    // despertador para la fecha nueva y volveria a depender del barrido.
    programarCorte(extendida)
    return extendida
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

  /*
    AL PRENDER EL REGALO SE DEVUELVE LO QUE QUEDABA.

    Desde que la clase paga descuenta el saldo AL ENTREGAR la maquina, una
    sesion regalada ya le cobro al usuario. Congelarle el reloj sin devolverle
    nada seria regalarle el tiempo cobrandoselo: exactamente al reves de lo que
    significa el gesto.

    Se devuelve en el instante en que empieza el beneficio, que es cuando la
    persona deja de pagar. Por eso `minutosSobrantes` sigue devolviendo cero
    para una sesion sin cargo: lo que sobraba ya volvio, y acreditarlo otra vez
    al terminar seria pagarlo dos veces.

    Solo para las clases que se financian con saldo: en la gratis no hay nada
    que devolver, porque nunca se descontó nada.
  */
  let devueltos = 0
  if (activo && !sesion.sin_cargo) {
    const clase = await claseDe(sesion)
    if (seFinanciaConSaldo(clase)) devueltos = minutosSobrantes(sesion)
  }

  await db.transaction(async (trx) => {
    await trx('sesiones').where({ id: sesionId }).update(activo
      ? { sin_cargo: true, sin_cargo_por: actorId, sin_cargo_desde: trx.fn.now(), sin_cargo_motivo: motivo, updated_at: trx.fn.now() }
      // Se limpia todo el juego: dejar el motivo de un beneficio que ya no esta
      // es dejar una pantalla que dice que sigue.
      : { sin_cargo: false, sin_cargo_por: null, sin_cargo_desde: null, sin_cargo_motivo: null, updated_at: trx.fn.now() })

    if (devueltos > 0) {
      await trx('users').where({ id: sesion.user_id }).increment('minutos', devueltos)
    }
  })

  const fresca = await db('sesiones').where({ id: sesionId }).first()
  const yaVencida = Boolean(fresca.vence_at && new Date(fresca.vence_at).getTime() <= Date.now())

  // El corte inmediato. `devolver: false` porque el tiempo que se estaba usando
  // era regalado: no hay minutos pagos que acreditar --- devolverlos seria
  // fabricar tiempo canjeable a partir de un beneficio que se acaba de quitar.
  let terminada = false
  if (!activo && yaVencida) {
    await terminar(sesionId, { motivo: 'sin_tiempo', devolver: false })
    terminada = true
  } else {
    // Prendido, `programarCorte` ve `sin_cargo` y lo unico que hace es SACAR el
    // despertador: una maquina regalada no vence. Apagado y con fecha futura,
    // lo vuelve a poner. Las dos ramas son la misma llamada.
    programarCorte(fresca)
  }

  return {
    sesion: terminada ? await db('sesiones').where({ id: sesionId }).first() : fresca,
    yaVencida,
    terminada,
    // Lo que volvio al banco al prender el regalo. La pantalla lo dice: un saldo
    // que se mueve solo, sin explicacion, se lee como un error.
    minutos_devueltos: devueltos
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

  /*
    LA GRACIA LA DICE LA CLASE, Y NO UNA CONSTANTE.

    Eran tres minutos escritos aca, y tres minutos es MENOS DE LO QUE TARDA
    WINDOWS EN ARRANCAR. Como el latido sale del ping del WebSocket de la
    consola, quien pide la maquina, lee las credenciales y tarda en abrir la
    consola perdia el turno sin haber hecho nada mal --- se vieron cuatro
    sesiones seguidas terminadas como «abandonada», tres de ellas de Windows ---.

    La comparacion se hace contra la columna de la clase, en la misma consulta:
    asi cada clase puede tener la suya y cambiarla no pide un despliegue. Con
    `gracia_minutos = 0` no se recoge nada.
  */
  const abandonadas = await db('sesiones')
    .join('clases_de_servicio', 'clases_de_servicio.id', 'sesiones.clase_id')
    .where('sesiones.estado', 'activa')
    .where('sesiones.sin_cargo', false)
    .where('clases_de_servicio.acredita_sobrante', false)
    .where('clases_de_servicio.gracia_minutos', '>', 0)
    .whereNotNull('sesiones.visto_at')
    .whereRaw('sesiones.visto_at < DATE_SUB(NOW(), INTERVAL clases_de_servicio.gracia_minutos MINUTE)')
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
  seFinanciaConSaldo,
  programarCorte,
  esperaHastaElCorte,
  rearmarCortes,
  terminar,
  extender,
  tocar,
  barrer,
  sesionViva,
  minutosSobrantes,
  ponerSinCargo,
  minutosParaLaSesion,
  cupoDelDia,
  cuandoSeLibera,
  nombreDeVm,
  imagenesDeLaClase,
  catalogoOfrecido,
  imagenParaLaClase,
  VIVAS,
  GRACIA_MINUTOS_POR_OMISION
}
