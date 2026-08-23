'use strict'

const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const sesiones = require('../services/sesiones')
const cola = require('../services/cola')
const presupuesto = require('../services/presupuesto')
const libvirtDomain = require('../services/libvirtDomain')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, created, asyncHandler } = require('../utils/http')

/**
 * La cara del cliente del ciber, en cinco endpoints.
 *
 * Es deliberadamente chica. El panel de hosting tiene rutas para editar,
 * redimensionar, reinstalar, montar ISOs y publicar plantillas; el cliente del
 * ciber hace exactamente cuatro cosas: pedir una maquina, mirar la cola, ver sus
 * credenciales y terminar. Todo lo demas lo decide el sistema.
 *
 * `GET /mia` es el unico que la pantalla consulta seguido, y contesta las tres
 * preguntas juntas --- ¿tengo sesion?, ¿que lugar tengo en la cola?, ¿cuanto me
 * queda? --- porque son la misma pregunta desde el punto de vista de quien mira:
 * "¿que esta pasando?". Partirlas obligaria a la pantalla a coordinar tres
 * respuestas que pueden ser de momentos distintos.
 */

const router = express.Router()
router.use(authenticate)

/**
 * Si el dominio de una sesion esta encendido. `null` si no se pudo averiguar.
 *
 * `estaActivo` recibe un ESTADO y no un nombre --- devuelve `true` para
 * cualquier string no vacio ---, asi que se le pasa lo que devuelve
 * `domainState`. Pasarle el nombre directamente compila, corre, y contesta
 * "encendida" siempre.
 */
async function estaEncendida (nombre) {
  if (!nombre) return null
  const estado = await libvirtDomain.domainState(nombre).catch(() => null)
  if (estado == null) return null
  return libvirtDomain.estaActivo(estado)
}

const pedirSchema = z.object({
  clase: z.enum(['gratis', 'paga']).optional(),
  // La imagen concreta. Opcional: sin ella se entrega la primera disponible
  // para esa clase, que es el caso del cliente que solo aprieta "prendela".
  template_id: z.coerce.number().int().min(1).optional()
})

const extenderSchema = z.object({
  minutos: z.coerce.number().int().min(1).max(24 * 60)
})

/**
 * Lo que se le muestra al cliente sobre su propia sesion.
 *
 * La contraseña viaja SOLO aca y solo al dueño: es lo que necesita para entrar a
 * su maquina, y tiene que poder volver a verla --- se le fue el cartel, cerro la
 * pestaña, volvio de otra. Ver la cabecera de la migracion sobre por que se
 * guarda en claro.
 */
function forma (sesion, extra = {}) {
  if (!sesion) return null
  return {
    id: sesion.id,
    estado: sesion.estado,
    familia: sesion.familia,
    // El id de la MAQUINA, que es lo que necesita la consola: `/console/:id`
    // habla de VMs, no de sesiones. Mandar el de la sesion abriria la consola de
    // otra maquina, o de ninguna.
    vm_id: sesion.vm_id,
    vm_nombre: sesion.vm_nombre,
    usuario: sesion.usuario,
    password: sesion.password,
    vence_at: sesion.vence_at,
    // El reloj esta congelado. Va al cliente y no solo a administracion: si no
    // se lo decimos, ve un contador que no baja y no sabe si es un regalo o un
    // error --- y en la duda, no usa la maquina.
    sin_cargo: Boolean(sesion.sin_cargo),
    // Lo que la pantalla necesita para el reloj, ya calculado: restar fechas en
    // el navegador depende de que el reloj del telefono este bien puesto, y a
    // menudo no lo esta.
    //
    // `null` cuando esta sin cargo, igual que cuando no hay vencimiento: la
    // pantalla ya sabe dibujar "sin reloj", y mandar el numero congelado seria
    // mandar una cuenta regresiva que miente.
    segundos_restantes: (sesion.vence_at && !sesion.sin_cargo)
      ? Math.max(0, Math.round((new Date(sesion.vence_at).getTime() - Date.now()) / 1000))
      : null,
    ...extra
  }
}

/** ¿Que esta pasando conmigo? */
router.get('/mia', asyncHandler(async (req, res) => {
  const sesion = await sesiones.sesionViva(req.user.id)
  if (!sesion) {
    const usuario = await db('users').where({ id: req.user.id }).first()
    // `minutos_gratis` sale de la clase y no de una constante en la pantalla.
    // Estaba escrito a mano en el frontend, asi que cambiar el tope en "Topes"
    // dejaba el cartel mintiendo -- decia 15 y la sesion duraba otra cosa. Un
    // numero que se muestra tiene que salir del mismo lugar del que sale la
    // decision.
    const gratis = await presupuesto.clasePorClave('gratis').catch(() => null)
    return ok(res, {
      sesion: null,
      minutos: Number(usuario.minutos),
      minutos_gratis: gratis ? gratis.minutos_por_sesion : 0,
      gratis_habilitada: Boolean(gratis && gratis.enabled),
      /*
        LO QUE LE QUEDA DE GRATIS HOY, DICHO ANTES DE QUE PIDA.

        `pedir` ya rechaza al que agoto el cupo, pero enterarse recien al apretar
        el boton convierte un limite en una sorpresa --- y la sorpresa llega
        justo cuando la persona ya decidio ponerse a trabajar ---.

        `null` cuando la clase no tiene tope: la pantalla no dibuja nada y no
        hay que inventar un numero para el caso «sin limite».
      */
      cupo_gratis: gratis ? await sesiones.cupoDelDia(req.user.id, gratis) : null,
      /*
        TODO el catalogo, y con que plan se prende cada cosa.

        Antes esto era `imagenesDeLaClase(saldo > 0 ? 'paga' : 'gratis')`, o
        sea: UNA clase, deducida del saldo. Se reporto el efecto --- al marcar
        las plantillas de Windows como «solo paga» dejaron de aparecer en la
        pantalla principal --- y el efecto es peor de lo que suena: el cliente
        sin saldo, que es a quien hay que convencer, no se enteraba de que
        existian.

        Ahora van todas, cada una con `en_gratis` y `en_paga`. La pantalla
        muestra el sistema y, al elegirlo, ofrece solamente los planes con los
        que se puede prender. La compuerta no se movio: `pedir` sigue
        validando la clase pedida contra la plantilla pedida.
      */
      imagenes: (await sesiones.catalogoOfrecido()).map((t) => ({
        id: t.id,
        nombre: t.name,
        familia: t.os_family,
        logo: t.logo_url,
        en_gratis: t.en_gratis_ok,
        en_paga: t.en_paga_ok,
        // Cuanta maquina entrega ESTA imagen en cada plan. Sale del plan de la
        // plantilla, y de la clase cuando no hay plan. Va por imagen y no una
        // sola vez para todas porque justamente eso es lo que la tabla de
        // planes permite: que un Windows y un XFCE no den lo mismo.
        tamanio_gratis: t.tamanio_gratis,
        tamanio_paga: t.tamanio_paga
      })),
      clases: await presupuesto.estado()
    })
  }
  const enCola = sesion.estado === 'en_cola' ? await cola.posicionDe(sesion.id) : null
  /*
    EL ESTADO DE ENERGIA DE LA MAQUINA, QUE NO ES EL ESTADO DE LA SESION.

    Son dos cosas distintas y hasta ahora la pantalla solo conocia la primera.
    Alguien que apaga la maquina desde adentro --- el boton de apagar de XFCE, o
    el menu de inicio de Windows --- se queda con una sesion viva, el reloj
    corriendo, y una consola en negro que no explica nada. La unica salida era
    terminar la sesion y perder el tiempo que quedaba.

    Con el estado a la vista, la pantalla puede ofrecer prenderla de nuevo.
  */
  const encendida = await estaEncendida(sesion.vm_nombre)
  // Si al terminar vuelve algo al banco o no. La pantalla lo necesita para no
  // MENTIR: el cartel de «terminar» prometia devolver los minutos que sobraban
  // sin mirar la clase, y en la gratis eso es falso --- ahi el tiempo se
  // reinicia, no se acumula ---. Sale de la clase y no de una constante en el
  // frontend, que es lo que se desincroniza cuando alguien cambia la regla.
  const clase = await db('clases_de_servicio').where({ id: sesion.clase_id }).first()
  return ok(res, {
    sesion: forma(sesion, {
      cola: enCola,
      devuelve_sobrante: Boolean(clase && clase.acredita_sobrante),
      // Si se le puede sumar tiempo SIN cortar. Es lo que decide si la pantalla
      // ofrece estirar la sesión en curso o solamente cargar para la próxima:
      // en la gratis no se estira --- ahí está el momento de venta del ciber ---
      // y prometerlo sería ofrecer un botón que va a dar 400.
      permite_extender: Boolean(clase && clase.permite_extender),
      // `null` cuando no se pudo averiguar: la pantalla no debe inventar que
      // esta apagada y ofrecer prenderla si no lo sabe.
      encendida
    })
  })
}))

/**
 * Prender, reiniciar o apagar SU maquina, sin terminar la sesion.
 *
 * ------------------------------------------------------------------------
 * POR QUE NO ALCANZA CON LAS RUTAS DE `/vms`
 * ------------------------------------------------------------------------
 *
 * Porque el cliente del ciber no tiene permisos sobre VMs --- se los sacamos a
 * proposito, ver `USER_PERMISSIONS` ---, y darle `vms.power.own` le abriria
 * tambien todo lo demas que cuelga de ahi. Lo que puede hacer es prender y
 * apagar LA MAQUINA DE SU SESION VIVA, y eso es exactamente lo que autoriza
 * esta ruta: no mira permisos, mira que la sesion sea suya y este activa.
 *
 * ------------------------------------------------------------------------
 * `apagar` ES APAGAR, NO TERMINAR
 * ------------------------------------------------------------------------
 *
 * El reloj sigue corriendo con la maquina apagada, y tiene que ser asi: el
 * tiempo se cobra por estar reservada, no por estar encendida. Quien quiera
 * dejar de gastar termina la sesion, que es otro boton y dice otra cosa.
 */
const energiaSchema = z.object({
  accion: z.enum(['encender', 'reiniciar', 'apagar'])
})

router.post('/:id/energia', validate(energiaSchema), asyncHandler(async (req, res) => {
  const sesion = await db('sesiones').where({ id: Number(req.params.id) }).first()
  if (!sesion || sesion.user_id !== req.user.id) throw ApiError.notFound('No existe esa sesión')
  if (sesion.estado !== 'activa' || !sesion.vm_nombre) {
    throw ApiError.conflict('La máquina todavía no está entregada')
  }

  const { accion } = req.body
  if (accion === 'encender') await libvirtDomain.startDomain(sesion.vm_nombre)
  else if (accion === 'reiniciar') await libvirtDomain.rebootDomain(sesion.vm_nombre)
  // `waitMs: 0`: el apagado ordenado de `shutdownDomain` espera por defecto a
  // que el huesped termine, y Windows tarda mas que cualquier timeout de HTTP
  // razonable. La intencion ya quedo expresada con el `virsh shutdown`; el
  // estado real lo trae el sondeo de `/mia`, que la pantalla ya hace.
  else await libvirtDomain.shutdownDomain(sesion.vm_nombre, { waitMs: 0 })

  await audit.record(req, {
    action: `sesion.energia.${accion}`,
    targetType: 'sesion',
    targetId: sesion.id,
    details: { vm: sesion.vm_nombre }
  })

  // El estado se relee y no se asume: `encender` sobre un dominio que ya estaba
  // corriendo no cambia nada, y contestar "encendida" sin mirar seria contestar
  // lo que se pidio y no lo que paso.
  return ok(res, { encendida: await estaEncendida(sesion.vm_nombre) })
}))

/**
 * Dame una maquina.
 *
 * La CLASE la manda el cliente, y no se deduce del saldo. Se deducia --- «si
 * tiene minutos es paga, si no es gratis» --- y eso mezclaba las dos logicas en
 * una sola linea escondida: la pantalla ofrecia elegir un plan y el servidor
 * elegia otro por su cuenta. `pedir` valida que la clase pedida sea posible.
 */
router.post('/', validate(pedirSchema), asyncHandler(async (req, res) => {
  const sesion = await sesiones.pedir(req.user.id, {
    clase: req.body.clase || 'gratis',
    templateId: req.body.template_id || null
  })
  await audit.record(req, {
    action: 'sesion.pedir',
    targetType: 'sesion',
    targetId: sesion.id,
    details: { clase: req.body.clase || 'gratis', familia: sesion.familia, template_id: sesion.template_id }
  })

  // Se intenta entregar EN EL ACTO y no se espera al barrido: si hay lugar, el
  // cliente tiene que ver su maquina ahora, no dentro de un minuto.
  const entregada = await sesiones.entregarSiguiente(req.body.clase || 'gratis').catch((err) => {
    console.error(`[sesion ${sesion.id}] entrega inmediata fallo: ${err.message}`)
    return null
  })

  const final = await db('sesiones').where({ id: sesion.id }).first()
  const enCola = final.estado === 'en_cola' ? await cola.posicionDe(final.id) : null
  return created(res, forma(final, { cola: enCola, entregada_ya: Boolean(entregada) }))
}))

/** Terminar: destruye la maquina y devuelve los minutos pagos que sobran. */
router.post('/:id/terminar', asyncHandler(async (req, res) => {
  const sesion = await db('sesiones').where({ id: Number(req.params.id) }).first()
  if (!sesion) throw ApiError.notFound('No existe esa sesión')
  if (sesion.user_id !== req.user.id) throw ApiError.forbidden('Esa sesión no es tuya')

  const terminada = await sesiones.terminar(sesion.id, { motivo: 'terminada', devolver: true })
  await audit.record(req, {
    action: 'sesion.terminar',
    targetType: 'sesion',
    targetId: sesion.id,
    details: { minutos_devueltos: Number(terminada?.minutos_devueltos || 0) }
  })
  const usuario = await db('users').where({ id: req.user.id }).first()
  return ok(res, {
    minutos_devueltos: Number(terminada?.minutos_devueltos || 0),
    minutos: Number(usuario.minutos)
  })
}))

/** Sumar minutos del banco al reloj de una sesión viva. */
router.post('/:id/extender', validate(extenderSchema), asyncHandler(async (req, res) => {
  const sesion = await db('sesiones').where({ id: Number(req.params.id) }).first()
  if (!sesion) throw ApiError.notFound('No existe esa sesión')
  if (sesion.user_id !== req.user.id) throw ApiError.forbidden('Esa sesión no es tuya')

  const extendida = await sesiones.extender(sesion.id, req.body.minutos)
  await audit.record(req, {
    action: 'sesion.extender',
    targetType: 'sesion',
    targetId: sesion.id,
    details: { minutos: req.body.minutos }
  })
  return ok(res, forma(extendida))
}))

/**
 * Correr la caducidad de una sesion ajena. Exclusivo de administracion.
 *
 * ------------------------------------------------------------------------
 * DOS FORMAS, Y SON DISTINTAS
 * ------------------------------------------------------------------------
 *
 *   `minutos`    suma o resta al vencimiento actual (con signo).
 *   `vence_at`   pone la fecha exacta.
 *
 * Va una o la otra, nunca las dos. Sumar es lo de todos los dias --- "dale media
 * hora mas" --- y por eso queda; poner la fecha existe para el caso en que uno
 * sabe A QUE HORA tiene que terminar y no cuanto falta: "hasta las 18", "hasta
 * el viernes". Calcular la resta a mano para expresarlo en minutos es donde se
 * pone un cero de mas.
 *
 * Va auditado y con el motivo obligatorio: regalar tiempo es una operacion con
 * consecuencia economica, y en dos meses "¿por que esta sesion duro cuatro
 * horas?" tiene que tener respuesta.
 *
 * ------------------------------------------------------------------------
 * PONER UNA FECHA PASADA CORTA LA MAQUINA EN EL ACTO
 * ------------------------------------------------------------------------
 *
 * Es la misma regla que quitar el «sin cargo» vencido, y por el mismo motivo:
 * esperar al barrido deja hasta un minuto una maquina corriendo que ya se
 * decidio que no corre mas. Se corta y la respuesta lo dice (`terminada`).
 */
const ajustarSchema = z.object({
  minutos: z.coerce.number().int().min(-100000).max(100000).optional(),
  // ISO 8601. La pantalla manda la fecha en UTC ya resuelta: interpretar una
  // fecha "local" del lado del servidor es depender de que las dos zonas
  // coincidan, y no coinciden.
  vence_at: z.string().datetime({ offset: true }).optional(),
  motivo: z.string().min(3).max(255)
}).refine(
  (b) => (b.minutos === undefined) !== (b.vence_at === undefined),
  { message: 'Mandá `minutos` (sumar o restar) o `vence_at` (la fecha exacta), no las dos ni ninguna' }
)

router.post('/:id/ajustar', authorize('billing.manage'), validate(ajustarSchema), asyncHandler(async (req, res) => {
  const id = Number(req.params.id)
  const sesion = await db('sesiones').where({ id }).first()
  if (!sesion || !['activa', 'preparando'].includes(sesion.estado)) {
    throw ApiError.conflict('La sesión no está activa')
  }

  const porMinutos = req.body.minutos !== undefined
  await db('sesiones').where({ id }).update(porMinutos
    ? {
        vence_at: db.raw('DATE_ADD(vence_at, INTERVAL ? SECOND)', [Math.round(req.body.minutos * 60)]),
        minutos_asignados: Number(sesion.minutos_asignados) + req.body.minutos,
        updated_at: db.fn.now()
      }
    : {
        vence_at: new Date(req.body.vence_at),
        // `minutos_asignados` sigue a la fecha: es lo que se entrego, y dejarlo
        // viejo haria que el proximo ajuste por minutos partiera de un numero
        // que no describe nada. Se recalcula contra la entrega, no contra ahora:
        // "cuanto dura esta sesion en total" no cambia porque uno mire tarde.
        minutos_asignados: Math.max(0, Math.round(
          (new Date(req.body.vence_at).getTime() - new Date(sesion.entregada_at || sesion.created_at).getTime()) / 60000
        )),
        updated_at: db.fn.now()
      })

  const fresca = await db('sesiones').where({ id }).first()
  const yaVencida = Boolean(fresca.vence_at && new Date(fresca.vence_at).getTime() <= Date.now())

  // Una fecha en el pasado sobre una sesion que NO esta sin cargo es un apagado
  // pedido. Con `sin_cargo` puesto no se corta: el beneficio es justamente que
  // el vencimiento no se aplica, y correr la fecha por abajo no lo levanta.
  let terminada = false
  if (yaVencida && !fresca.sin_cargo) {
    await sesiones.terminar(id, { motivo: 'sin_tiempo', devolver: false })
    terminada = true
  }

  await audit.record(req, {
    action: 'sesion.ajustar',
    targetType: 'sesion',
    targetId: id,
    details: {
      modo: porMinutos ? 'minutos' : 'fecha',
      minutos: req.body.minutos ?? null,
      vence_at_antes: sesion.vence_at,
      vence_at_despues: fresca.vence_at,
      motivo: req.body.motivo,
      usuario: sesion.user_id,
      terminada_en_el_acto: terminada
    }
  })
  return ok(res, {
    ...forma(await db('sesiones').where({ id }).first()),
    ya_vencida: yaVencida,
    terminada
  })
}))

/**
 * «Sin cargo»: congelar el vencimiento de una sesion, o descongelarlo.
 *
 * Es el que deja regalar tiempo INDEFINIDO y poder deshacerlo. `vence_at` no se
 * toca: prendido, el barrido saltea la sesion; apagado, vuelve la fecha que
 * siempre estuvo guardada y el barrido hace lo que hubiera hecho sin el regalo
 * --- si esa fecha ya paso, la termina en la pasada siguiente, que es un minuto.
 *
 * Y si al quitarlo la fecha guardada ya paso, la maquina se corta EN EL ACTO ---
 * `terminada` en la respuesta lo dice. No se espera al barrido: ese minuto, con
 * alguien adentro, es una maquina corriendo que el administrador ya decidio que
 * no corre mas. `ya_vencida` viaja igual porque es el motivo, y la pantalla
 * tiene que poder explicar por que se apago.
 *
 * Motivo obligatorio al PRENDERLO y no al apagarlo: conceder es lo que hay que
 * poder explicar despues; sacar un beneficio es volver al estado normal.
 */
router.post('/:id/sin-cargo', authorize('billing.manage'), validate(z.object({
  activo: z.boolean(),
  motivo: z.string().max(255).optional()
}).refine((b) => !b.activo || (b.motivo || '').trim().length >= 3, {
  message: 'Poné un motivo: en dos meses es la única respuesta a «¿por qué esta cuenta no vencía?»',
  path: ['motivo']
})), asyncHandler(async (req, res) => {
  const r = await sesiones.ponerSinCargo(Number(req.params.id), {
    activo: req.body.activo,
    actorId: req.user.id,
    motivo: req.body.motivo || null
  })
  await audit.record(req, {
    action: req.body.activo ? 'sesion.sin_cargo.conceder' : 'sesion.sin_cargo.quitar',
    targetType: 'sesion',
    targetId: r.sesion.id,
    details: {
      motivo: req.body.motivo || null,
      usuario: r.sesion.user_id,
      // La fecha que quedo guardada abajo del regalo. Es el dato que hace
      // auditable la operacion: sin el, no se puede saber cuanto se regalo.
      vence_at: r.sesion.vence_at,
      ya_vencida: r.yaVencida,
      terminada_en_el_acto: r.terminada
    }
  })
  return ok(res, { ...forma(r.sesion), ya_vencida: r.yaVencida, terminada: r.terminada })
}))

/** El estado de las dos colas. Lo mira la pantalla de espera y la de administración. */
router.get('/colas', asyncHandler(async (_req, res) => {
  return ok(res, {
    clases: await presupuesto.estado(),
    gratis: await cola.foto('gratis'),
    paga: await cola.foto('paga')
  })
}))

module.exports = router
