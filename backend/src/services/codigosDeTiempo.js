'use strict'

const crypto = require('node:crypto')
const db = require('../db/knex')
const { ApiError } = require('../utils/errors')

/**
 * Codigos de tiempo: un texto que se canjea por minutos.
 *
 * ------------------------------------------------------------------------
 * SE CANJEA CUANDO SE QUIERE, NO SOLO AL REGISTRARSE
 * ------------------------------------------------------------------------
 *
 * En el panel de hosting el codigo iba en el formulario de alta y se canjeaba al
 * verificar el correo. Para un ciber eso es al reves de como se usa: los codigos
 * se reparten en papel, en un volante, en el mostrador --- y quien lo recibe ya
 * tiene cuenta. Asi que el canje es una operacion suelta, disponible siempre,
 * desde la pantalla del cliente.
 *
 * Efecto secundario que conviene: dejo de estar atado al alta, asi que un codigo
 * que se agota no rompe ningun registro a medio camino.
 *
 * ------------------------------------------------------------------------
 * EL TOPE POR CUENTA LO HACE CUMPLIR LA BASE
 * ------------------------------------------------------------------------
 *
 * No hay `SELECT COUNT(*)` seguido de `INSERT`: entre los dos hay una ventana, y
 * dos pedidos simultaneos con el mismo codigo la cruzan --- que es exactamente lo
 * que va a pasar cuando el codigo circule por WhatsApp. Se inserta con el
 * `use_index` que corresponde y **se deja que la base rechace el duplicado**.
 * La carrera la pierde el segundo INSERT, no el negocio.
 */

/** Sin `0`, `O`, `1`, `I` ni `L`: el codigo se dicta por telefono y se tipea de un papel. */
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

function sugerir (largo = 8) {
  let s = ''
  // `randomInt` y no `Math.random`: un codigo adivinable es tiempo regalado, y
  // no cuesta nada hacerlo bien.
  for (let i = 0; i < largo; i++) s += ALFABETO[crypto.randomInt(ALFABETO.length)]
  return s
}

/** Mayusculas y sin espacios. Lo que se guarda y con lo que se compara. */
function normalizar (codigo) {
  return String(codigo || '').trim().toUpperCase().replace(/\s+/g, '')
}

/**
 * Por que NO se puede canjear, o `null` si se puede.
 *
 * Devuelve la razon y no un booleano porque cada una manda a un lugar distinto:
 * "vencido" no se arregla igual que "ya lo usaste". Un `false` pelado obliga a la
 * pantalla a inventar un mensaje generico.
 *
 * `ahora` entra por parametro para poder probar el vencimiento sin tocar el
 * reloj del proceso.
 */
function motivoDeRechazo (codigo, usosTotales, usosDeLaCuenta, ahora = Date.now()) {
  if (!codigo || !codigo.enabled) return 'noExiste'
  if (codigo.vence_at && new Date(codigo.vence_at).getTime() <= ahora) return 'vencido'
  if (codigo.max_usos > 0 && usosTotales >= codigo.max_usos) return 'agotado'
  if (codigo.max_usos_por_cuenta > 0 && usosDeLaCuenta >= codigo.max_usos_por_cuenta) return 'yaUsado'
  return null
}

/**
 * Canjea un codigo y acredita sus minutos. Todo en una transaccion.
 *
 * `forUpdate` sobre la fila del codigo serializa dos canjes simultaneos del
 * MISMO codigo, que es lo que hace confiable el tope total. El tope por cuenta lo
 * sostiene ademas el UNIQUE, que cubre el caso en que dos procesos distintos
 * lleguen a la vez.
 */
async function canjear (userId, codigoCrudo) {
  const texto = normalizar(codigoCrudo)
  if (!texto) throw ApiError.badRequest('Escribí un código')

  return db.transaction(async (trx) => {
    const codigo = await trx('codigos_de_tiempo').where({ codigo: texto }).forUpdate().first()

    const [{ total }] = codigo
      ? await trx('canjes_de_codigo').where({ codigo_id: codigo.id }).count({ total: 'id' })
      : [{ total: 0 }]
    const [{ mios }] = codigo
      ? await trx('canjes_de_codigo').where({ codigo_id: codigo.id, user_id: userId }).count({ mios: 'id' })
      : [{ mios: 0 }]

    const motivo = motivoDeRechazo(codigo, Number(total), Number(mios))
    if (motivo) {
      // El mismo 400 para «no existe» y para «está deshabilitado»: distinguirlos
      // le diria a quien prueba codigos al azar cuando acerto uno real.
      const MENSAJES = {
        noExiste: 'Ese código no existe o ya no está disponible',
        vencido: 'Ese código venció',
        agotado: 'Ese código ya se agotó',
        yaUsado: 'Ya usaste ese código'
      }
      throw ApiError.badRequest(MENSAJES[motivo])
    }

    await trx('canjes_de_codigo').insert({
      codigo_id: codigo.id,
      user_id: userId,
      minutos: codigo.minutos,
      codigo_texto: codigo.codigo,
      use_index: Number(mios)
    })

    await trx('users').where({ id: userId }).increment('minutos', codigo.minutos)
    const usuario = await trx('users').where({ id: userId }).first()

    return {
      minutos_acreditados: codigo.minutos,
      minutos: Math.floor(Number(usuario.minutos)),
      codigo: codigo.codigo,
      descripcion: codigo.descripcion || null
    }
  })
}

/** El catalogo para administracion, con los usos ya contados. */
async function listar () {
  const codigos = await db('codigos_de_tiempo').orderBy('id', 'desc')
  const usos = await db('canjes_de_codigo')
    .whereNotNull('codigo_id')
    .groupBy('codigo_id')
    .select('codigo_id')
    .count({ n: 'id' })
  const porCodigo = Object.fromEntries(usos.map((u) => [u.codigo_id, Number(u.n)]))

  return codigos.map((c) => ({
    id: c.id,
    codigo: c.codigo,
    minutos: c.minutos,
    descripcion: c.descripcion || null,
    max_usos: c.max_usos,
    max_usos_por_cuenta: c.max_usos_por_cuenta,
    vence_at: c.vence_at,
    enabled: Boolean(c.enabled),
    usos: porCodigo[c.id] || 0,
    // Ya resuelto, para que la pantalla no repita la regla: un codigo puede
    // estar `enabled` y no servir --- agotado, o vencido.
    agotado: c.max_usos > 0 && (porCodigo[c.id] || 0) >= c.max_usos,
    vencido: Boolean(c.vence_at && new Date(c.vence_at).getTime() <= Date.now())
  }))
}

module.exports = { canjear, listar, sugerir, normalizar, motivoDeRechazo, ALFABETO }
