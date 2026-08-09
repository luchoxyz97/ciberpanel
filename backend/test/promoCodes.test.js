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
