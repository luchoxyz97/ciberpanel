'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const promoCodes = require('../src/services/promoCodes')

test('normalizar deja el codigo listo para comparar', () => {
  assert.equal(promoCodes.normalizar(' verano25 '), 'VERANO25')
  assert.equal(promoCodes.normalizar('Verano 25'), 'VERANO25', 'los espacios internos tambien se van')
  assert.equal(promoCodes.normalizar(''), '')
  assert.equal(promoCodes.normalizar(null), '', 'no revienta con null')
  assert.equal(promoCodes.normalizar(undefined), '')
})

test('el alfabeto sugerido no tiene caracteres que se confundan al dictarlos', () => {
  for (const ambiguo of ['O', '0', 'I', '1']) {
    assert.ok(!promoCodes.ALFABETO.includes(ambiguo), `${ambiguo} no puede estar en el alfabeto`)
  }
})

test('sugerirCodigo respeta el largo, el alfabeto y no se repite', () => {
  const vistos = new Set()
  for (let i = 0; i < 200; i++) {
    const code = promoCodes.sugerirCodigo()
    assert.equal(code.length, 10)
    assert.match(code, /^[A-Z2-9]+$/)
    assert.equal(promoCodes.normalizar(code), code, 'ya viene normalizado')
    vistos.add(code)
  }
  // 32^10 combinaciones: 200 sorteos repetidos serian una señal de que el
  // generador no esta usando el CSPRNG.
  assert.equal(vistos.size, 200, 'no hubo colisiones en 200 sorteos')
})

test('sugerirCodigo acepta otro largo', () => {
  assert.equal(promoCodes.sugerirCodigo(6).length, 6)
  assert.equal(promoCodes.sugerirCodigo(20).length, 20)
})

test('canjear sin codigo no hace nada y no toca la base', async () => {
  // `trx` a proposito inutilizable: si la funcion intentara consultar algo con
  // un id nulo, este stub lo delataria con un TypeError en vez de dejar pasar
  // una consulta silenciosa.
  const trxQueExplota = () => { throw new Error('no deberia consultar la base') }
  assert.equal(await promoCodes.canjear(1, null, trxQueExplota), null)
  assert.equal(await promoCodes.canjear(1, undefined, trxQueExplota), null)
  assert.equal(await promoCodes.canjear(1, 0, trxQueExplota), null)
})

test('resolverParaRegistro sin codigo devuelve null sin consultar', async () => {
  const trxQueExplota = () => { throw new Error('no deberia consultar la base') }
  assert.equal(await promoCodes.resolverParaRegistro(null, trxQueExplota), null)
  assert.equal(await promoCodes.resolverParaRegistro('', trxQueExplota), null)
  assert.equal(await promoCodes.resolverParaRegistro(undefined, trxQueExplota), null)
})

test('resolverParaRegistro rechaza un codigo inexistente con el motivo por campo', async () => {
  // Stub que responde "no hay fila", como haria la base con un codigo que no
  // existe, vencio o se agoto -- los tres casos comparten mensaje a proposito.
  const chain = { where: () => chain, whereNull: () => chain, orWhereNull: () => chain, orWhereRaw: () => chain, orWhere: () => chain, first: async () => undefined }
  const trx = () => chain
  trx.fn = { now: () => 'NOW()' }

  await assert.rejects(
    () => promoCodes.resolverParaRegistro('NOEXISTE', trx),
    (err) => {
      assert.equal(err.status, 400)
      assert.equal(err.messageKey, 'errors.auth.promoInvalid')
      // Va con `details` por campo para que el formulario pueda marcar el input
      // del codigo en rojo, y no solo mostrar un cartel arriba.
      assert.equal(err.details[0].field, 'promo_code')
      return true
    }
  )
})

/**
 * El tope por cuenta.
 *
 * Se prueba con un stub y no contra la base porque lo que importa aca es el
 * ORDEN y la ARITMETICA: que el tope se mire antes de consumir un uso del tope
 * global, y que el `use_index` salga bien incluso sin tope. Que el UNIQUE cierre
 * la carrera lo garantiza el motor, y eso no se prueba con un stub.
 *
 * Los codigos van con `credits: 0` a proposito: asi `canjear` no llama a
 * `billing.record` y el test no necesita una base ni un doble del libro mayor.
 */
function stubDeCanje ({ codigo, canjesPrevios }) {
  const hechos = { incrementos: 0, insertado: null }

  const trx = (tabla) => {
    if (tabla === 'promo_codes') {
      const cadena = {
        where: () => cadena,
        whereNull: () => cadena,
        orWhereRaw: () => cadena,
        first: async () => codigo,
        increment: async () => { hechos.incrementos++; return 1 }
      }
      return cadena
    }
    if (tabla === 'promo_redemptions') {
      const cadena = {
        where: () => cadena,
        count: () => cadena,
        first: async () => ({ n: canjesPrevios }),
        insert: async (fila) => { hechos.insertado = fila; return [1] }
      }
      return cadena
    }
    throw new Error(`tabla inesperada: ${tabla}`)
  }

  return { trx, hechos }
}

test('canjear respeta el tope por cuenta y NO consume un uso del tope global', async () => {
  const { trx, hechos } = stubDeCanje({
    codigo: { id: 7, code: 'VERANO', credits: 0, max_uses_per_user: 1 },
    canjesPrevios: 1
  })

  assert.equal(await promoCodes.canjear(42, 7, trx), null)
  // Lo que se esta protegiendo: si el chequeo estuviera DESPUES del UPDATE
  // condicional, este contador seria 1 y el uso se habria perdido para siempre.
  assert.equal(hechos.incrementos, 0)
  assert.equal(hechos.insertado, null)
})

test('canjear deja pasar mientras queden usos de la cuenta, y numera el canje', async () => {
  const { trx, hechos } = stubDeCanje({
    codigo: { id: 7, code: 'VERANO', credits: 0, max_uses_per_user: 3 },
    canjesPrevios: 1
  })

  const r = await promoCodes.canjear(42, 7, trx)
  assert.deepEqual(r, { credits: 0, code: 'VERANO' })
  assert.equal(hechos.incrementos, 1)
  assert.equal(hechos.insertado.use_index, 2)
})

test('sin tope por cuenta se sigue CONTANDO, porque el ordinal lo necesita', async () => {
  // El caso que parece de ahorro y no lo es: saltear la cuenta cuando el tope es
  // nulo dejaria todos los canjes de esa cuenta en `use_index = 1`, y el
  // UNIQUE(promo_code_id, user_id, use_index) rechazaria el segundo. O sea que
  // "ilimitado" seria el unico valor roto.
  for (const sinTope of [null, undefined]) {
    const { trx, hechos } = stubDeCanje({
      codigo: { id: 7, code: 'LIBRE', credits: 0, max_uses_per_user: sinTope },
      canjesPrevios: 4
    })

    const r = await promoCodes.canjear(42, 7, trx)
    assert.deepEqual(r, { credits: 0, code: 'LIBRE' })
    assert.equal(hechos.insertado.use_index, 5)
  }
})

test('canjear con un codigo que ya no existe devuelve null sin tocar nada', async () => {
  const { trx, hechos } = stubDeCanje({ codigo: undefined, canjesPrevios: 0 })

  assert.equal(await promoCodes.canjear(42, 7, trx), null)
  assert.equal(hechos.incrementos, 0)
})
