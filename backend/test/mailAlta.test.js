'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const mailTemplates = require('../src/services/mailTemplates')
const { PLANTILLAS } = require('../src/config/emailTemplates')

/**
 * Las tres variantes del aviso de alta. Es una constante y no una lista repetida
 * en cada test porque ya paso una vez: al agregar la tercera (modo laboratorio)
 * habia siete listas literales `['vm.created.public', 'vm.created.private']`, y
 * una plantilla nueva entra sin que ninguna la mire -- que es exactamente el
 * agujero que estos tests existen para tapar.
 */
const ALTAS = ['vm.created.public', 'vm.created.private', 'vm.created.homelab']

/**
 * El aviso de alta de una VM. Lleva la contrasena en el cuerpo por decision del
 * operador (2026-08-09), asi que estos tests cuidan las dos cosas que esa
 * decision vuelve criticas: que el texto sea legible sin ambiguedad, y que el
 * panel no conserve el secreto mas de lo necesario.
 */

test('hay una plantilla por modo de red, y ninguna "vm.created" suelta', () => {
  // El acceso a una VM cambia por completo segun tenga IP publica o no, y el
  // motor de plantillas no tiene condicionales. Si alguien reintroduce
  // `vm.created`, el seed la sembraria y quedaria una plantilla editable que no
  // se manda nunca.
  for (const k of ALTAS) assert.ok(PLANTILLAS[k], `falta ${k}`)
  assert.equal(PLANTILLAS['vm.created'], undefined)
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

test('la plantilla publica ofrece los DOS accesos', () => {
  const def = PLANTILLAS['vm.created.public']
  for (const locale of ['es', 'en']) {
    const cuerpo = def.defaults[locale].body_html
    for (const v of ['vm_public_ip', 'vm_public_port', 'vm_private_ip', 'vm_private_port']) {
      assert.match(cuerpo, new RegExp(`\\{\\{\\s*${v}\\s*\\}\\}`), `${locale} no usa ${v}`)
    }
  }
})

test('las tres avisan de cambiar la contrasena Y de que queda en el buzon', () => {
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

test('las seis variantes ofrecen la salida cuando la contrasena no funciona', () => {
  // Son 3 plantillas x 2 idiomas y es facil que una quede sin la frase -- me
  // paso al escribirlas. Y es la que importa: si la credencial no llego al
  // huesped, el correo es lo unico que el usuario tiene en la mano, y la consola
  // del panel es la unica via que no depende de esa contrasena.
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

test('la plantilla de laboratorio no promete internet ni una IP publica', () => {
  // Es el punto entero de que exista una tercera: las otras dos afirman cosas
  // que en un panel sobre red privada son falsas -- una promete "desde
  // internet", la otra ofrece "agregale una IP publica" que ese panel no tiene
  // para dar. Cualquiera de las dos manda al usuario a algo que no existe.
  const def = PLANTILLAS['vm.created.homelab']
  assert.ok(!def.vars.includes('vm_public_ip'))

  // Nombrar internet esta bien -- y hace falta: el texto dice "no desde
  // internet", que es justo lo que el usuario necesita entender, y por eso se
  // exige que ESE renglon este. Lo que no puede aparecer es el OFRECIMIENTO, que
  // es lo que manda a intentar algo que no existe. Toma dos formas concretas en
  // las otras plantillas: el titular "1. Desde internet" y la invitacion a
  // agregar una IP publica.
  const negacion = { es: /no desde internet/i, en: /not from the internet/i }
  for (const locale of ['es', 'en']) {
    const cuerpo = def.defaults[locale].body_html
    assert.doesNotMatch(cuerpo, /\{\{\s*vm_public/)
    assert.match(cuerpo, negacion[locale], `${locale} no aclara que no se entra desde internet`)
    assert.doesNotMatch(cuerpo, /<b>1\. (Desde internet|From the internet)/i, `${locale} ofrece entrar desde internet`)
    assert.doesNotMatch(cuerpo, /IP p[uú]blica|public IP/i, `${locale} ofrece una IP pública que este panel no tiene`)
  }
})

test('la plantilla de laboratorio da la direccion del servidor Y la propia de la maquina', () => {
  // Las dos hacen falta y significan cosas distintas: la del servidor es por
  // donde se entra desde cualquier equipo de la casa, y la propia es la que
  // sirve desde otra VM o por VPN. Con una sola, la mitad de los caminos de
  // entrada quedan sin documentar en el unico lugar donde el usuario los busca.
  const def = PLANTILLAS['vm.created.homelab']
  for (const locale of ['es', 'en']) {
    const cuerpo = def.defaults[locale].body_html
    for (const v of ['vm_host_ip', 'vm_host_port', 'vm_private_ip', 'vm_private_port']) {
      assert.match(cuerpo, new RegExp(`\\{\\{\\s*${v}\\s*\\}\\}`), `${locale} no usa ${v}`)
    }
  }
})
