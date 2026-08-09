'use strict'

/**
 * El aviso de alta pasa a ser DOS plantillas, una por modo de red.
 *
 * `vm.created` desaparece del catalogo (`config/emailTemplates.js`) y la
 * reemplazan `vm.created.public` y `vm.created.private`. El motivo esta ahi: el
 * acceso a una VM cambia por completo segun tenga IP publica o no, y el motor de
 * plantillas es `{{variable}}` a secas, sin condicionales.
 *
 * Por que hay que BORRAR la fila vieja y no alcanza con sacarla del catalogo.
 * `GET /settings/email-templates` lista lo que hay en la TABLA, no en el
 * catalogo, asi que una fila huerfana le aparece al operador en Ajustes como una
 * plantilla mas -- editable, con "Restaurar", y sin ninguna marca de que ya no se
 * usa--. Editarla no rompe nada y tampoco hace nada: es exactamente el fallo
 * silencioso que este panel viene arrastrando en otras formas.
 *
 * Se pierde la personalizacion que el operador le hubiera hecho a `vm.created`.
 * No hay forma de migrarla: los cuerpos nuevos tienen otra estructura y otras
 * variables, y arrastrar el texto viejo dejaria una plantilla que referencia
 * `{{vm_ip}}` y `{{vm_port}}`, que ya no existen. El seed siembra las dos nuevas
 * con su texto por defecto.
 */

exports.up = async function up (knex) {
  const viejas = await knex('email_templates').where({ template_key: 'vm.created' }).del()
  if (viejas) console.log(`[migracion] borradas ${viejas} fila(s) de la plantilla "vm.created" (la reemplazan vm.created.public y vm.created.private)`)
}

exports.down = async function down () {
  // Irreversible a proposito: el seed vuelve a sembrar `vm.created` si se
  // restaura el catalogo viejo, y recrear aca una fila con el texto por defecto
  // pisaria la personalizacion que el operador le hubiera hecho despues.
}
