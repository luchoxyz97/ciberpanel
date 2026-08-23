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
  DOS FAMILIAS DE NUMEROS QUE SE CONFUNDEN, Y CONVIENE NOMBRARLAS.

  `max_*` es el PRESUPUESTO de la clase: cuanto hierro del host le toca en
  total. `vcpus` / `memoria_mb` / `disco_gb` es el TAMANO DE CADA MAQUINA que
  esa clase entrega.

  Los segundos estaban en la base desde el principio y no se podian editar
  desde ningun lado --- habia que entrar a MySQL ---, asi que "cuantos nucleos
  tiene la maquina de una sesion" era una pregunta sin respuesta en el panel.
  La plantilla tampoco los tiene: una plantilla declara MINIMOS (`min_disk_gb`,
  `min_memory_mb`) y ni siquiera habla de nucleos, porque el tamano no es una
  propiedad de la imagen sino de lo que se vende.

  Dividir el presupuesto por el tamano da cuantas sesiones entran de verdad, y
  por eso van juntos en la misma pantalla.
*/
const claseSchema = z.object({
  max_sesiones: z.coerce.number().int().min(0).max(500),
  max_vcpus: z.coerce.number().int().min(0).max(4096),
  max_memoria_mb: z.coerce.number().int().min(0).max(4096 * 1024),
  // El tamano de cada maquina. Los pisos son los mismos que exige el alta de
  // una VM (ver el schema de `routes/vms.js`): por debajo, la sesion se crea y
  // falla al aprovisionar, que es el peor lugar donde fallar.
  vcpus: z.coerce.number().int().min(1).max(128),
  memoria_mb: z.coerce.number().int().min(256).max(1024 * 1024),
  disco_gb: z.coerce.number().int().min(1).max(4096),
  minutos_por_sesion: z.coerce.number().int().min(0).max(24 * 60),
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
      // El tamano de CADA maquina de la clase, que es otra cosa que el tope.
      vcpus: c.vcpus,
      memoria_mb: c.memoria_mb,
      disco_gb: c.disco_gb,
      minutos_por_sesion: c.minutos_por_sesion,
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

  // Y el aviso que evita el bug mas dificil de leer de esta pantalla: achicar
  // el tamaño de la maquina por debajo de los minimos de una plantilla que la
  // clase ofrece. La plantilla no se rompe ni desaparece del catalogo: deja de
  // poder entregarse, y el sintoma le llega al cliente como «esa maquina no
  // esta disponible». Decirlo aca es decirlo en el unico momento en que se
  // puede corregir sin adivinar.
  const columna = clase.clave === 'gratis' ? 'en_gratis' : 'en_paga'
  const noEntran = await db('os_templates')
    .where({ enabled: true }).where(columna, true)
    .where(function () {
      this.where('min_disk_gb', '>', req.body.disco_gb)
        .orWhere('min_memory_mb', '>', req.body.memoria_mb)
    })
    .select('name', 'min_disk_gb', 'min_memory_mb')
  for (const t of noEntran) {
    avisos.push(`«${t.name}» necesita ${t.min_disk_gb} GB de disco y ${Math.round(t.min_memory_mb / 1024)} GB de memoria, y esta clase pasa a dar ${req.body.disco_gb} GB y ${Math.round(req.body.memoria_mb / 1024)} GB. Deja de poder entregarse.`)
  }

  await db('clases_de_servicio').where({ id: clase.id }).update({
    ...req.body,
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
