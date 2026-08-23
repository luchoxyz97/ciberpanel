'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { z } = require('zod')

/**
 * Un PATCH tiene que escribir SOLO lo que le mandaron.
 *
 * ---------------------------------------------------------------------------
 * EL BUG QUE ESTO EVITA
 * ---------------------------------------------------------------------------
 *
 * El schema de edicion de plantillas salia de `baseSchema.partial()`, y
 * `baseSchema` traia `.default(...)` en cinco campos. En Zod, `.partial()`
 * envuelve cada campo en `ZodOptional`, pero un `ZodDefault` ADENTRO sigue
 * aplicando su default cuando la clave no viene. Asi que
 *
 *     PATCH /templates/7  {"en_gratis": true}
 *
 * llegaba al handler como
 *
 *     {en_gratis: true, en_paga: false, min_disk_gb: 10,
 *      min_memory_mb: 1024, enabled: true}
 *
 * y el handler escribe lo que le llega. Marcar «Gratis» apagaba «Paga» --- los
 * dos interruptores se comportaban como un boton de radio ---, cualquier
 * edicion reescribia los minimos de disco y memoria, y `enabled` volvia a
 * `true` sola.
 *
 * Nada de eso falla ruidosamente: la respuesta es 200 y el dato queda mal.
 *
 * ---------------------------------------------------------------------------
 * POR QUE SE PRUEBA ASI Y NO SOBRE EL ROUTER
 * ---------------------------------------------------------------------------
 *
 * Porque lo que hay que fijar es la PROPIEDAD, no una ruta: cualquier schema de
 * PATCH que alguien arme mañana con `.partial()` sobre un objeto con defaults
 * tiene el mismo agujero. El primer test la demuestra sobre Zod pelado --- para
 * que quede escrito que el comportamiento es de la biblioteca y no un descuido
 * nuestro --- y el segundo la exige sobre los schemas de verdad.
 */

test('`.partial()` NO desactiva los `.default()`: es la trampa', () => {
  const conDefaults = z.object({
    a: z.boolean().default(false),
    b: z.boolean().default(true)
  }).partial()

  // Si algún día Zod cambiara esto, el test falla y hay que releer el arreglo.
  assert.deepEqual(conDefaults.parse({ a: true }), { a: true, b: true },
    'los defaults siguen aplicándose adentro de un .partial()')
})

test('sin defaults, un parche parcial devuelve exactamente lo que se mandó', () => {
  const sinDefaults = z.object({
    a: z.boolean(),
    b: z.boolean()
  }).partial()

  assert.deepEqual(sinDefaults.parse({ a: true }), { a: true })
})

/* -------------------------------------------------------------------------
 * Y ahora sobre los schemas reales del panel.
 * ---------------------------------------------------------------------- */

/**
 * Los campos de `os_templates` que un PATCH nunca puede tocar sin que se lo
 * pidan. Los tres primeros son datos que rompen el aprovisionamiento si se
 * pierden; los dos últimos son la compuerta del catálogo.
 */
const NO_SE_TOCAN = ['min_disk_gb', 'min_memory_mb', 'enabled', 'en_gratis', 'en_paga']

test('el PATCH de plantillas no inventa campos', () => {
  // Se lee el router entero y se le pide el schema por dentro: importar el
  // módulo arrastraría la base de datos.
  const fs = require('node:fs')
  const path = require('node:path')
  const fuente = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'templates.js'), 'utf8')

  // La forma del bug era literal: `.default(` adentro del objeto del que sale
  // el schema de PATCH. Si vuelve a aparecer ahí, esto lo dice por su nombre.
  const bloque = fuente.slice(fuente.indexOf('const CAMPOS = {'), fuente.indexOf('const baseSchema = z.object(CAMPOS)'))
  assert.ok(bloque.length > 0, 'no encontré la declaración de campos de plantillas')
  assert.ok(!bloque.includes('.default('),
    'los campos de los que sale el PATCH no pueden traer `.default(...)`: se aplican igual y el PATCH pisa lo que no le pidieron')

  for (const campo of NO_SE_TOCAN) {
    assert.ok(bloque.includes(`${campo}:`), `falta el campo ${campo} en la declaración`)
  }
})
