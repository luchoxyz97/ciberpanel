'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const vencimiento = require('../src/services/vencimientoDeVms')

/**
 * El barrido de vencimientos BORRA, y no puede borrar de mas.
 *
 * Se prueba la CONSULTA y no la pasada entera: lo que puede salir caro es
 * destruir una maquina que no correspondia, y eso lo decide el `where`. La
 * consulta se arma con knex y no se ejecuta --- `toSQL()` la vuelve texto ---,
 * asi que el test no depende de la base ni destruye nada.
 *
 * Las dos condiciones que defiende:
 *
 *  - `expira_at` no nulo y pasado. Lo obvio, y lo unico que hace que una maquina
 *    sin fecha --- que son casi todas --- este a salvo por construccion.
 *  - `sin_cargo = false`. Es el interruptor entero: sin esta linea, el beneficio
 *    no serviria para nada porque el barrido borraria igual.
 *
 * Lo que **no** filtra, a proposito: `xml_gestionado_por_panel`. Las maquinas
 * importadas del host quedan afuera porque la ruta que pone la fecha las rechaza
 * --- ahi, donde la persona esta mirando ---, no porque el barrido las saltee.
 * Un filtro aca seria un no-op silencioso: la fecha se guardaria, nadie la
 * ejecutaria, y quien la puso se quedaria creyendo que la maquina vence.
 */

test('la consulta filtra por fecha y por sin_cargo, y por nada mas', () => {
  const { sql, bindings } = vencimiento.consultaDeVencidas().toSQL()
  const plano = sql.toLowerCase()

  assert.match(plano, /`expira_at` is not null/, 'sin fecha no vence nada')
  assert.match(plano, /`expira_at` < current_timestamp/, 'solo las ya pasadas')
  assert.match(plano, /`sin_cargo` = \?/, 'el beneficio tiene que filtrar')

  // Un solo binding, y en `false`. Si se diera vuelta, el `where` seguiria
  // pareciendo correcto y haria exactamente lo contrario: borrar justo las
  // regaladas y dejar el resto.
  assert.deepEqual(bindings, [false])
})

test('no selecciona mas columnas de las que usa', () => {
  // `select('id', 'name')` y no `select('*')`: el barrido recorre todas las VMs
  // cada minuto, y traerse el XML y los blobs de cada una para leer dos campos
  // es trabajo que nadie mira. La fila entera se relee despues, dentro del
  // bucle, para revalidar antes de destruir.
  const { sql } = vencimiento.consultaDeVencidas().toSQL()
  assert.match(sql, /select `id`, `name`/)
})

test('el barrido revalida cada VM antes de destruirla', () => {
  // No es paranoia: el barrido corre cada minuto y destruir es irreversible.
  // Entre el `SELECT` y el borrado alguien puede poner `sin_cargo` o correr la
  // fecha desde el panel, y esas dos operaciones se aplican EN CALIENTE.
  // Destruir igual seria destruir algo que un administrador acaba de decidir
  // conservar --- y no hay forma de deshacerlo.
  const fuente = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'services', 'vencimientoDeVms.js'), 'utf8')
  const bucle = fuente.slice(fuente.indexOf('for (const fila of vencidas)'), fuente.indexOf('return { borradas }'))

  assert.match(bucle, /await db\('vms'\)\.where\(\{ id: fila\.id \}\)\.first\(\)/,
    'la fila se tiene que releer adentro del bucle')
  assert.match(bucle, /if \(vm\.sin_cargo\) continue/, 'y saltear la que quedo sin cargo')
  assert.match(bucle, /getTime\(\) > Date\.now\(\)/, 'y la que ya no esta vencida')
  assert.match(bucle, /catch/, 'un fallo no puede dejar sin revisar a las que siguen')
})

test('una maquina de una sesion viva se borra terminando la sesion', () => {
  // Borrar la VM por abajo dejaria una sesion `activa` apuntando a una maquina
  // que ya no existe --- y el cliente veria un reloj corriendo sobre nada.
  // Terminar la sesion destruye la VM Y cierra el reloj, marca el motivo y
  // libera el lugar en la cola.
  const fuente = require('node:fs').readFileSync(
    require('node:path').join(__dirname, '..', 'src', 'services', 'vencimientoDeVms.js'), 'utf8')
  const fn = fuente.slice(fuente.indexOf('async function borrarPorVencimiento'))

  assert.match(fn, /sesiones\.terminar/, 'con sesion viva, va por `terminar`')
  assert.match(fn, /devolver: false/, 'no se acredita sobrante: se acabo el tiempo')
  assert.match(fn, /vmProvisioning\.deleteVm/, 'sin sesion, borrado directo')
})
