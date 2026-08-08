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

module.exports = { paginationSchema, nonEmptyPatch, HORAS_MES }
