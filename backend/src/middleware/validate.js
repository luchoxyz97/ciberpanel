'use strict'

const { ApiError } = require('../utils/errors')
const { resolveLocale, zodLocale, translate } = require('../i18n')

/**
 * Un mensaje que empieza con `errors.` es una clave del catalogo, no un texto.
 *
 * Las variables salen del propio issue de zod, porque un mensaje custom no
 * recibe parametros: `z.string().min(10, 'errors.validation.passwordMin')` no
 * tiene forma de decirle al catalogo cuanto vale ese 10. Zod ya lo trae en
 * `issue.minimum`, asi que el limite se toma de ahi y el texto no lo repite --
 * si lo repitiera, cambiar el minimo en el schema dejaria el mensaje mintiendo.
 */
function mensajeDeIssue (issue, locale) {
  const crudo = String(issue.message || '')
  if (!crudo.startsWith('errors.')) return crudo
  const params = {
    min: issue.minimum,
    max: issue.maximum,
    campo: Array.isArray(issue.path) ? issue.path.join('.') : undefined
  }
  return translate(locale, crudo, params) || crudo
}

/**
 * Valida `body`, `query` o `params` contra un schema de Zod y reemplaza el
 * valor original por el parseado (con coerciones y defaults ya aplicados).
 *
 * El idioma de los mensajes de zod se pasa **por parse** y no con `z.config()`
 * global: aquello es estado compartido del proceso, y dos pedidos concurrentes
 * con idiomas distintos se pisarian los mensajes. El sintoma seria "a veces el
 * error sale en el otro idioma", imposible de reproducir a mano.
 *
 * Con esto quedan traducidos TODOS los mensajes de validacion de una sola vez,
 * incluidos los `details[].message` que el panel cuelga de cada campo -- y sin
 * tocar `erroresPorCampo()` del frontend. Los mensajes propios de cada schema
 * (los pocos que estan escritos a mano) siguen saliendo tal cual.
 */
function validate (schema, source = 'body') {
  return (req, res, next) => {
    const locale = resolveLocale(req)
    const result = schema.safeParse(req[source], { error: zodLocale(locale) })
    if (!result.success) {
      const details = result.error.issues.map(i => ({
        field: i.path.join('.') || source,
        // Un mensaje escrito a mano en el schema GANA sobre el locale de zod, y
        // eso dejaba los errores por campo en español dentro de una respuesta en
        // ingles -- justo los que el panel cuelga de cada input, o sea los mas
        // visibles. La convencion: si el mensaje custom parece una clave del
        // catalogo, se traduce; si es un texto suelto, sale tal cual.
        message: mensajeDeIssue(i, locale)
      }))
      return next(ApiError.badRequestKey('errors.validation.invalidData', null, details))
    }
    // req.query es un getter de solo lectura en Express 5.
    if (source === 'query') req.validatedQuery = result.data
    else req[source] = result.data
    next()
  }
}

module.exports = { validate }
