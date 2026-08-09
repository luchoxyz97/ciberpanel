'use strict'

const { z } = require('zod')
const { MESSAGES } = require('./messages')

/**
 * Resolucion de idioma y traduccion de los mensajes del servidor.
 */

const LOCALES = ['es', 'en']
const BASE = 'es'

/**
 * Que idioma pidio el cliente.
 *
 * `Accept-Language` es un encabezado CORS-safelisted: el navegador lo manda sin
 * preflight y no hubo que tocar la configuracion de `cors()`.
 *
 * El parseo es a proposito minimo -- no se implementan los factores de calidad
 * del RFC. Los valores reales que llegan son `es` o `en` porque los pone el
 * propio panel; lo unico que hace falta es no romperse con lo que mande un
 * navegador cualquiera (`es-AR,es;q=0.9,en;q=0.8`).
 */
function resolveLocale (req) {
  const crudo = String((req && typeof req.get === 'function' && req.get('accept-language')) || '')
  for (const parte of crudo.split(',')) {
    const corto = parte.trim().slice(0, 2).toLowerCase()
    if (LOCALES.includes(corto)) return corto
  }
  return BASE
}

function interpolar (texto, params) {
  if (!params) return texto
  return String(texto).replace(/\{(\w+)\}/g, (crudo, nombre) => {
    const valor = params[nombre]
    return valor === undefined || valor === null ? crudo : String(valor)
  })
}

/**
 * Traduce una clave. Con respaldo en español y, si tampoco esta, devuelve
 * `null` -- para que quien llama pueda caer al mensaje literal que ya tenia.
 *
 * Nunca lanza: un error de traduccion no puede impedir que se reporte el error
 * de verdad.
 */
function translate (locale, key, params) {
  if (!key) return null
  const cat = MESSAGES[LOCALES.includes(locale) ? locale : BASE] || {}
  const texto = cat[key] || (MESSAGES[BASE] || {})[key]
  if (!texto) {
    console.warn(`[i18n] falta el mensaje "${key}"`)
    return null
  }
  return interpolar(texto, params)
}

/**
 * El error map de zod para el idioma pedido.
 *
 * Se pasa POR PARSE (`schema.safeParse(data, { error })`) y **nunca** con
 * `z.config()` global: aquello es estado compartido del proceso, y dos requests
 * concurrentes con idiomas distintos se pisarian los mensajes. Con dos usuarios
 * el sintoma seria "a veces el error sale en el otro idioma", que es imposible
 * de reproducir a mano.
 *
 * Dato util: el default de zod v4 SIN locale es ingles
 * (`Invalid email address`), asi que hasta ahora el panel ya mostraba ingles en
 * cualquier campo sin mensaje propio -- eran mayoria.
 */
function zodLocale (locale) {
  return locale === 'en' ? z.locales.en().localeError : z.locales.es().localeError
}

module.exports = { LOCALES, BASE, resolveLocale, translate, zodLocale }
