'use strict'

const { z } = require('zod')

/**
 * Piezas de validacion que estaban copiadas en las cinco rutas paginadas.
 *
 * No es prolijidad: son las reglas que definen el contrato de la API. Con cinco
 * copias, subir el tope de `limit` o cambiar el mensaje de "no hay campos"
 * significa acordarse de cinco lugares, y la copia que se olvida no falla --
 * simplemente se comporta distinto que sus hermanas.
 */

/** `?page=&limit=`, tal como los normaliza despues `utils/http.pagination()`. */
const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional()
})

/**
 * Un PATCH tiene que traer al menos un campo.
 *
 * Sin esto, `PATCH` con `{}` pasa la validacion, corre el UPDATE con solo
 * `updated_at` y devuelve 200 como si hubiera hecho algo.
 */
function nonEmptyPatch (schema) {
  return schema.refine((v) => Object.keys(v).length > 0, { message: 'No hay campos para actualizar' })
}

/**
 * El mes promedio (365*24/12).
 *
 * El precio real de cobro es el horario; el mensual es como se lo piensa. Esta
 * constante es el puente entre los dos y estaba declarada en tres archivos del
 * backend y cuatro del frontend. Que una copia dijera 720 no rompe nada: solo
 * hace que el precio que se escribe y el que se cobra no coincidan, y que
 * parezca un error de redondeo.
 */
const HORAS_MES = 730

/**
 * Cuantas horas tiene cada unidad de tiempo que el panel sabe cotizar.
 *
 * La tarifa siempre esta escrita por hora, asi que esto es el unico puente entre
 * "cuanto sale" y "por cuanto tiempo". Vive aca y no en el servicio de
 * presupuestos porque es la misma clase de constante que `HORAS_MES` y merece la
 * misma proteccion: una copia que diga otra cosa no rompe nada, solo hace que
 * dos pantallas muestren totales distintos y parezca un error de redondeo.
 *
 * `year` se DERIVA de `HORAS_MES`, no se escribe `8760`. Los dos valen lo mismo
 * hoy por construccion (730 = 365*24/12, y 730*12 = 8760 = 365*24), y derivarlo
 * garantiza que el dia que alguien discuta el mes promedio el año lo acompañe.
 */
const HORAS_POR_UNIDAD = {
  minute: 1 / 60,
  hour: 1,
  day: 24,
  month: HORAS_MES,
  year: HORAS_MES * 12
}

/** Las unidades en orden creciente: es el orden en que se ofrecen. */
const UNIDADES_DE_PERIODO = ['minute', 'hour', 'day', 'month', 'year']

module.exports = { paginationSchema, nonEmptyPatch, HORAS_MES, HORAS_POR_UNIDAD, UNIDADES_DE_PERIODO }
