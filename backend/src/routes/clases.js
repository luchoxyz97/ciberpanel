'use strict'

const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const presupuesto = require('../services/presupuesto')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ApiError } = require('../utils/errors')
const { ok, asyncHandler } = require('../utils/http')

/**
 * El presupuesto de hierro de cada clase.
 *
 * Va junto a los topes del host y no en una pantalla propia porque contesta la
 * misma pregunta desde el otro lado: aquellos dicen cuanto hierro HAY, estos
 * cuanto le toca a cada clase. Mirar uno sin el otro no sirve para decidir nada.
 *
 * Y es lo unico que se configura del reparto: **el largo de la cola no se toca
 * porque no se configura**. Es el resultado de este presupuesto y de la demanda.
 * Si la cola paga se alarga, la respuesta es correr esta linea o comprar
 * hierro, no prometer una espera mas corta.
 */

const router = express.Router()
router.use(authenticate)

/*
  ACA VA EL PRESUPUESTO, Y NO EL TAMANO DE CADA MAQUINA.

  `max_*` es cuanto hierro del host le toca a la clase EN TOTAL. Cuanto lleva
  CADA sesion se decide por plantilla y por clase, en `planes_de_plantilla`
  (ver `routes/templates.js`), y ahi tiene que quedarse: la respuesta correcta
  depende de las dos cosas --- un Windows 11 con 2 GB no arranca, un XFCE sobre
  Debian con 8 GB es hierro regalado ---.

  Durante un rato el tamano se pudo editar TAMBIEN aca, y eran los mismos tres
  numeros en dos pantallas. Dos lugares para el mismo valor es un lugar donde
  mirar y otro donde equivocarse, asi que quedo uno solo.

  Las columnas `vcpus` / `memoria_mb` / `disco_gb` de la clase siguen existiendo
  y siguen siendo el valor por omision de una plantilla que todavia no tiene
  plan propio --- una recien publicada ---. No se editan: la pantalla de
  plantillas muestra ese numero heredado y guardarlo lo fija.
*/
const claseSchema = z.object({
  max_sesiones: z.coerce.number().int().min(0).max(500),
  max_vcpus: z.coerce.number().int().min(0).max(4096),
  max_memoria_mb: z.coerce.number().int().min(0).max(4096 * 1024),
  minutos_por_sesion: z.coerce.number().int().min(0).max(24 * 60),
  // Cuanto aguanta una sesion sin que nadie la mire. El latido sale del ping
  // del WebSocket de la CONSOLA, no del panel: mirar las credenciales sin abrir
  // la consola no cuenta. Por eso el numero tiene que dar para que la maquina
  // arranque --- Windows tarda dos o tres minutos --- y para que la persona
  // llegue a entrar. `0` apaga la recoleccion.
  gracia_minutos: z.coerce.number().int().min(0).max(24 * 60),
  // Cuantas sesiones puede pedir UNA CUENTA por dia en esta clase. Es el freno
  // que le faltaba a la gratis: sin el, terminar una y pedir la siguiente
  // convierte «una hora gratis» en «gratis para siempre», y nadie paga por la
  // misma maquina que ya tiene sin pagar. `0` = sin limite, que es lo correcto
  // en la paga --- ahi el freno es el saldo ---.
  max_por_dia: z.coerce.number().int().min(0).max(100),
  permite_extender: z.boolean().optional(),
  enabled: z.boolean().optional()
})

/** Las clases con su uso actual, que es lo que hace legible el numero. */
router.get('/', authorize('settings.manage'), asyncHandler(async (_req, res) => {
  const filas = await db('clases_de_servicio').orderBy('id')
  const estado = await presupuesto.estado()
  return ok(res, filas.map((c) => {
    const vivo = estado.find((e) => e.clave === c.clave)
    return {
      id: c.id,
      clave: c.clave,
      nombre: c.nombre,
      max_sesiones: c.max_sesiones,
      max_vcpus: c.max_vcpus,
      max_memoria_mb: c.max_memoria_mb,
      minutos_por_sesion: c.minutos_por_sesion,
      gracia_minutos: c.gracia_minutos,
      max_por_dia: c.max_por_dia,
      permite_extender: Boolean(c.permite_extender),
      // No se expone `acredita_sobrante` para editar: es lo que impide que
      // alguien acumule tiempo gratis terminando sesiones al minuto dos. Un
      // interruptor de pantalla para eso seria un agujero a un clic.
      acredita_sobrante: Boolean(c.acredita_sobrante),
      enabled: Boolean(c.enabled),
      ocupado: vivo ? vivo.ocupado : null,
      en_cola: vivo ? vivo.en_cola : 0
    }
  }))
}))

router.put('/:clave', authorize('settings.manage'), validate(claseSchema), asyncHandler(async (req, res) => {
  const clase = await db('clases_de_servicio').where({ clave: req.params.clave }).first()
  if (!clase) throw ApiError.notFound(`No existe la clase "${req.params.clave}"`)

  // Bajar el tope por debajo de lo que YA esta corriendo no se rechaza: es una
  // operacion legitima --- "de aca en mas, menos" --- y rechazarla obligaria a
  // esperar a que se vacie la clase para poder achicarla. Las sesiones vivas
  // siguen hasta que se les acabe el tiempo; lo que no entra son las nuevas.
  const uso = await presupuesto.ocupado(clase.id)
  const avisos = []
  if (req.body.max_sesiones < uso.sesiones) {
    avisos.push(`Hay ${uso.sesiones} sesión(es) corriendo y el tope nuevo es ${req.body.max_sesiones}. Las que están siguen hasta que se les acabe el tiempo; no entran nuevas hasta bajar de ${req.body.max_sesiones}.`)
  }

  /*
    MOVER EL TOPE DIARIO RESETEA SU VENTANA.

    Sin esto, encenderlo mira 24 horas que ya estaban llenas y traba en el acto
    a quien pidio sesiones cuando la regla no existia --- paso, con cuentas de
    clientes reales, en el mismo minuto en que se puso el numero ---.

    Tambien se resetea al CAMBIARLO, y eso perdona lo corrido del dia. Es
    deliberado: quien administra esta calibrando cuanto regalar, y que probar un
    numero distinto deje gente trabada por arrastre convierte la perilla en algo
    que da miedo tocar. Apagarlo (`0`) borra la marca: no hay ventana que
    recordar.
  */
  const cambioElTope = Number(req.body.max_por_dia) !== Number(clase.max_por_dia)
  const desde = Number(req.body.max_por_dia) > 0
    ? (cambioElTope ? db.fn.now() : clase.max_por_dia_desde)
    : null

  await db('clases_de_servicio').where({ id: clase.id }).update({
    ...req.body,
    max_por_dia_desde: desde,
    updated_at: db.fn.now()
  })

  await audit.record(req, {
    action: 'clase.update',
    targetType: 'clase_de_servicio',
    targetId: clase.id,
    details: { clave: clase.clave, ...req.body }
  })

  return ok(res, { clave: clase.clave, avisos })
}))

module.exports = router
