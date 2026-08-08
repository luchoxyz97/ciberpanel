'use strict'

const { PLANTILLAS, LOCALES } = require('../src/config/emailTemplates')

/**
 * Siembra las plantillas de correo en los dos idiomas.
 *
 * `ignore` y NO `merge`: con `merge`, cada `npm run seed` de un despliegue
 * pisaria los textos que un administrador edito desde el panel. Es exactamente
 * el problema que el docblock de la migracion de `app_settings` explica para
 * `PANEL_NAME`, y ahi ya se decidio que gana lo que hay en la base.
 *
 * Volver al texto original no se hace corriendo el seed: se hace con el boton
 * "restaurar" de la pantalla de plantillas, que lee del mismo modulo que este
 * archivo.
 */
exports.seed = async function seed (knex) {
  const filas = []
  for (const [templateKey, def] of Object.entries(PLANTILLAS)) {
    for (const locale of LOCALES) {
      const base = def.defaults[locale]
      if (!base) continue
      filas.push({
        template_key: templateKey,
        locale,
        subject: base.subject,
        body_html: base.body_html
      })
    }
  }

  const insertadas = await knex('email_templates')
    .insert(filas)
    .onConflict(['template_key', 'locale'])
    .ignore()

  const total = await knex('email_templates').count({ n: '*' }).first()
  console.log(`[seed] plantillas de correo: ${Number(total.n)} en la base (${filas.length} en el catálogo)`)
  return insertadas
}
