'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const mailTemplates = require('../src/services/mailTemplates')
const { PLANTILLAS } = require('../src/config/emailTemplates')

/**
 * El aviso de alta. Queda UNO.
 *
 * Eran tres --- publica, privada y laboratorio --- porque el acceso a la maquina
 * cambiaba por completo segun tuviera IP publica, y el motor de plantillas no
 * tiene condicionales. En el ciber no hay caso: no se publica un solo puerto ni
 * existe la IP dedicada, asi que las dos que anunciaban una direccion publica
 * prometian algo que ya no se entrega.
 *
 * Sigue siendo una constante y no un literal repetido en cada test por el mismo
 * motivo de antes: si algun dia vuelve a haber mas de una, entra por aca y todos
 * los tests la miran solos.
 */
const ALTAS = ['vm.created.private']

/**
 * El aviso de alta de una VM. Lleva la contrasena en el cuerpo por decision del
 * operador (2026-08-09), asi que estos tests cuidan las dos cosas que esa
 * decision vuelve criticas: que el texto sea legible sin ambiguedad, y que el
 * panel no conserve el secreto mas de lo necesario.
 */

test('esta la plantilla de alta, y ninguna de las podadas sobrevive', () => {
  for (const k of ALTAS) assert.ok(PLANTILLAS[k], `falta ${k}`)
  // Si alguna volviera, el seed la sembraria y quedaria una plantilla editable
  // que no se manda nunca --- y peor, que promete una IP publica y unos puertos
  // publicados que este panel no tiene para dar.
  for (const k of ['vm.created', 'vm.created.public', 'vm.created.homelab']) {
    assert.equal(PLANTILLAS[k], undefined, `${k} sigue definida y no deberia`)
  }
})

test('las tres estan marcadas como sensibles, que es lo que hace que mailQueue olvide la clave', () => {
  // Sin `sensible`, `mail_queue.variables` conserva la contrasena en claro hasta
  // que la poda pasa a los siete dias.
  for (const k of ALTAS) assert.equal(PLANTILLAS[k].sensible, true, `${k} no es sensible`)
})

test('la contrasena esta en la lista blanca de las tres', () => {
  for (const k of ALTAS) {
    assert.ok(PLANTILLAS[k].vars.includes('vm_password'), `${k} no declara vm_password`)
  }
})

test('la plantilla privada NO ofrece un acceso publico que no existe', () => {
  // Es el punto del pedido: una VM sin IP publica tiene UN solo acceso, y
  // prometer otro manda al usuario a intentar una conexion que nunca va a andar.
  const def = PLANTILLAS['vm.created.private']
  assert.ok(!def.vars.includes('vm_public_ip'))
  assert.ok(!def.vars.includes('vm_public_port'))
  for (const locale of ['es', 'en']) {
    assert.doesNotMatch(def.defaults[locale].body_html, /\{\{\s*vm_public/)
  }
})

test('el aviso pide cambiar la contrasena Y dice que queda en el buzon', () => {
  // Las dos mitades importan: "cambiala" sin el motivo suena a formalidad, y el
  // motivo sin la instruccion deja al usuario sin saber que hacer. Mandar la
  // contrasena por correo solo es defendible si el correo lo dice.
  for (const k of ALTAS) {
    assert.match(PLANTILLAS[k].defaults.es.body_html, /cambi[aá]/i, `${k}/es no dice de cambiarla`)
    assert.match(PLANTILLAS[k].defaults.es.body_html, /buz[oó]n/i, `${k}/es no dice que queda en el buzón`)
    assert.match(PLANTILLAS[k].defaults.en.body_html, /change it|change the password/i, `${k}/en no dice de cambiarla`)
    assert.match(PLANTILLAS[k].defaults.en.body_html, /mailbox/i, `${k}/en no dice que queda en el buzón`)
  }
})

test('las dos variantes ofrecen la salida cuando la contrasena no funciona', () => {
  // Una plantilla x 2 idiomas, y es facil que una quede sin la frase -- me
  // paso al escribirlas. Y es la que importa: si la credencial no llego al
  // huesped, el correo es lo unico que el usuario tiene en la mano, y la consola
  // del panel es la unica via que no depende de esa contrasena --- de hecho, en
  // el ciber es la unica via, a secas.
  const esperado = { es: /consola del panel/i, en: /panel console/i }
  for (const k of ALTAS) {
    for (const locale of ['es', 'en']) {
      assert.match(PLANTILLAS[k].defaults[locale].body_html, esperado[locale], `${k}/${locale} no ofrece la consola`)
    }
  }
})

test('el texto plano no pega la etiqueta con el valor', () => {
  // Con las celdas pegadas, el correo del alta decia "ContrasenaVpAbc123#7" y no
  // se veia donde termina una cosa y empieza la otra -- justo en el dato que el
  // usuario tiene que copiar a mano.
  const html = '<table><tr><td>Contraseña</td><td>VpAbc123def#7</td></tr></table>'
  const texto = mailTemplates.htmlToText(html)
  assert.doesNotMatch(texto, /ContraseñaVpAbc/)
  assert.match(texto, /Contraseña\tVpAbc123def#7/)
})

test('todas las variables usadas en los cuerpos estan declaradas', () => {
  // El render reemplaza por vacio y avisa por consola una variable no declarada,
  // asi que un typo no rompe el envio: manda un correo con un hueco. Esto lo
  // caza antes.
  for (const k of ALTAS) {
    const permitidas = mailTemplates.variablesPermitidas(k)
    for (const locale of ['es', 'en']) {
      const def = PLANTILLAS[k].defaults[locale]
      for (const usada of mailTemplates.variablesUsadas(def.body_html + ' ' + def.subject)) {
        assert.ok(permitidas.includes(usada), `${k}/${locale} usa "${usada}", que no esta declarada`)
      }
    }
  }
})

