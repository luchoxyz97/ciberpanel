'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const { MESSAGES } = require('../src/i18n/messages')
const { resolveLocale, translate, zodLocale, LOCALES, BASE } = require('../src/i18n')

/** Un `req` de mentira: `resolveLocale` solo usa `req.get`. */
function req (acceptLanguage) {
  return { get: (h) => (h.toLowerCase() === 'accept-language' ? acceptLanguage : undefined) }
}

test('resolveLocale entiende lo que manda un navegador de verdad', () => {
  assert.equal(resolveLocale(req('en')), 'en')
  assert.equal(resolveLocale(req('es')), 'es')
  // Con region y factores de calidad, que es como llega de un navegador real.
  assert.equal(resolveLocale(req('en-US,en;q=0.9,es;q=0.8')), 'en')
  assert.equal(resolveLocale(req('es-AR,es;q=0.9,en;q=0.8')), 'es')
})

test('resolveLocale cae al español ante cualquier cosa rara', () => {
  for (const valor of [undefined, null, '', 'fr', 'zz-ZZ', 'basura', '*']) {
    assert.equal(resolveLocale(req(valor)), BASE, `deberia caer al base con: ${valor}`)
  }
  // Y sin `req` en absoluto: `translate` lo llaman lugares que no siempre tienen
  // uno completo.
  assert.equal(resolveLocale(undefined), BASE)
  assert.equal(resolveLocale({}), BASE)
})

/**
 * Los dos catalogos tienen que tener EXACTAMENTE las mismas claves.
 *
 * Una que falte en ingles no rompe nada -- cae al español por el respaldo-- pero
 * produce un panel mezclado, que es justo lo que este trabajo viene a evitar.
 * Este test es la unica forma de enterarse sin revisar 60 lineas a mano.
 */
test('los catalogos es y en tienen las mismas claves', () => {
  const es = Object.keys(MESSAGES.es).sort()
  const en = Object.keys(MESSAGES.en).sort()

  const faltanEnIngles = es.filter((k) => !MESSAGES.en[k])
  const sobranEnIngles = en.filter((k) => !MESSAGES.es[k])

  assert.deepEqual(faltanEnIngles, [], 'claves sin traducir al ingles')
  assert.deepEqual(sobranEnIngles, [], 'claves en ingles que no existen en español')
})

/**
 * Y los mismos `{placeholders}` en los dos idiomas.
 *
 * Una traduccion que se come un `{nombre}` produce una frase a la que le falta
 * un dato -- "Ya existe una máquina llamada" y nada mas-- y eso no falla en
 * ningun lado: sale al usuario y ya.
 */
test('cada mensaje usa los mismos placeholders en los dos idiomas', () => {
  const vars = (texto) => [...String(texto).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()

  for (const clave of Object.keys(MESSAGES.es)) {
    assert.deepEqual(
      vars(MESSAGES.en[clave]),
      vars(MESSAGES.es[clave]),
      `los placeholders de "${clave}" no coinciden entre idiomas`
    )
  }
})

test('translate interpola y respeta el idioma', () => {
  assert.equal(
    translate('es', 'errors.vm.nameTaken', { nombre: 'web1' }),
    'Ya existe una máquina llamada "web1"'
  )
  assert.equal(
    translate('en', 'errors.vm.nameTaken', { nombre: 'web1' }),
    'A machine named "web1" already exists'
  )
})

test('translate no lanza nunca', () => {
  // Un fallo de traduccion no puede impedir que se reporte el error de verdad.
  assert.equal(translate('es', 'clave.que.no.existe'), null)
  assert.equal(translate('es', null), null)
  assert.equal(translate('zz', 'errors.http.notFound'), MESSAGES.es['errors.http.notFound'], 'idioma raro cae al base')
  // Una variable que falta deja el marcador crudo en vez de "undefined".
  assert.match(translate('es', 'errors.vm.nameTaken', {}), /\{nombre\}/)
})

test('zodLocale devuelve un error map por idioma, y no toca estado global', () => {
  const { z } = require('zod')
  const schema = z.object({ email: z.string().email() })

  const enIngles = schema.safeParse({ email: 'x' }, { error: zodLocale('en') })
  const enEspanol = schema.safeParse({ email: 'x' }, { error: zodLocale('es') })

  assert.match(enIngles.error.issues[0].message, /email/i)
  assert.notEqual(enEspanol.error.issues[0].message, enIngles.error.issues[0].message)

  // Lo que de verdad importa: pedir uno NO cambia el default del proceso. Con
  // `z.config()` global, dos pedidos concurrentes con idiomas distintos se
  // pisarian los mensajes, y el sintoma seria imposible de reproducir a mano.
  const sinLocale = schema.safeParse({ email: 'x' })
  assert.equal(sinLocale.error.issues[0].message, 'Invalid email address', 'el default sigue intacto')
})

test('LOCALES es la lista corta y conocida', () => {
  assert.deepEqual([...LOCALES].sort(), ['en', 'es'])
})

/**
 * Ningun mensaje puede prometer un medio de pago que el panel puede tener
 * apagado.
 *
 * Con `topup_mode = 'manual'` la pasarela no existe para el usuario. Un mensaje
 * que diga "recargá por Mercado Pago" lo manda a una pantalla donde eso no esta,
 * y el sintoma es un ticket de soporte por cada cuenta de prueba que choca con
 * un limite. Los mensajes delegan en «Cargar saldo», que es la unica pantalla
 * que sabe que canales hay.
 *
 * Se recorre el catalogo entero y no solo los tres del trial: el proximo mensaje
 * que nombre la pasarela va a tener el mismo problema.
 */
test('ningun mensaje nombra la pasarela de pago', () => {
  // Las excepciones son los mensajes que SOLO se alcanzan cuando ya se esta
  // usando la pasarela. Ahi nombrarla no promete nada: describe donde paso lo
  // que paso, y omitirlo dejaria un error sin sujeto.
  const EXCEPCIONES = new Set([
    'errors.payments.gatewayFailed', // solo ocurre si hubo una llamada a la pasarela
    'errors.payments.noCheckout', //   habla de una fila de pago que ya existe
    'errors.payments.checkoutGone' //  habla de un checkout que existe de verdad
  ])

  for (const locale of LOCALES) {
    for (const [clave, texto] of Object.entries(MESSAGES[locale])) {
      if (EXCEPCIONES.has(clave)) continue
      assert.ok(
        !/mercado\s*pago/i.test(String(texto)),
        `${locale}/${clave} nombra la pasarela, que puede estar apagada por topup_mode`
      )
    }
  }
})
