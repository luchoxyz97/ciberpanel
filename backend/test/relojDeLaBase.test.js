'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const db = require('../src/db/knex')

/**
 * Que el reloj de la base y el del proceso sean EL MISMO reloj.
 *
 * ------------------------------------------------------------------------
 * POR QUE EXISTE ESTE ARCHIVO
 * ------------------------------------------------------------------------
 *
 * El panel escribe fechas límite de dos maneras distintas y las compara entre
 * sí todo el tiempo:
 *
 *   - desde MySQL:      `db.fn.now()`, `DEFAULT CURRENT_TIMESTAMP`, `DATE_ADD`
 *   - desde JavaScript: `new Date(Date.now() + minutos * 60000)`
 *
 * Las dos terminan en la misma columna, y `barrer()` pregunta
 * `vence_at < NOW()`. Si los dos relojes no marcan la misma hora, esa
 * comparación deja de significar lo que dice.
 *
 * El 2026-08-22 no la marcaban. `knexfile.js` tenía `timezone: 'Z'` --- mysql2
 * convertía cada `Date` a UTC --- y el servidor MySQL corría en `SYSTEM`, o sea
 * la hora de Argentina. Tres horas de diferencia, y siempre para el mismo lado:
 * todo lo que se guardaba desde JavaScript vencía tres horas TARDE.
 *
 * Medido sobre la sesión 8: entregada 22:54, quince minutos vendidos,
 * `vence_at` en 02:09. La máquina siguió viva, con la música sonando, y el
 * barrido pasó por al lado sin verla cada sesenta segundos durante horas.
 *
 * ------------------------------------------------------------------------
 * LO QUE ESTA PRUEBA NO PUEDE HACER
 * ------------------------------------------------------------------------
 *
 * No corrige nada: solo avisa. Es la única forma de enterarse, porque el bug no
 * rompe nada visible --- ninguna consulta falla, ningún log dice nada --- y se
 * manifiesta como "las cosas duran de más", que es lo último que alguien va a
 * salir a revisar.
 */

/** Cuánto pueden separarse los dos relojes antes de que sea un problema. */
const TOLERANCIA_MS = 5000

test('el NOW() de MySQL y el reloj de Node marcan la misma hora', async () => {
  const [filas] = await db.raw('select now() as n')
  const base = new Date(filas[0].n).getTime()
  const proceso = Date.now()
  const diferencia = Math.abs(proceso - base)

  assert.ok(
    diferencia < TOLERANCIA_MS,
    `El reloj de la base y el del proceso están a ${Math.round(diferencia / 1000)} s ` +
    `(${(diferencia / 3600000).toFixed(2)} h). Con esa diferencia, todo lo que se guarda ` +
    'como fecha límite desde JavaScript --- vence_at de las sesiones, expira_at de las VMs, ' +
    'el enfriamiento de las direcciones, los tokens de correo --- vence tarde o temprano de ' +
    'más. Revisar `timezone` en knexfile.js contra el `time_zone` del servidor MySQL.'
  )
})

test('una fecha guardada desde JavaScript vuelve a salir igual', async () => {
  // El viaje de ida y vuelta completo, que es lo que de verdad hace el panel:
  // se guarda un `Date` y despues se lo compara contra `NOW()` desde SQL.
  const [filas] = await db.raw('select ? < now() as yaPaso, ? < now() as todaviaNo', [
    new Date(Date.now() - 60_000),
    new Date(Date.now() + 60_000)
  ])

  assert.equal(Number(filas[0].yaPaso), 1, 'un minuto ATRAS tendría que estar vencido para la base')
  assert.equal(Number(filas[0].todaviaNo), 0, 'un minuto ADELANTE no tendría que estar vencido')
})

test.after(() => db.destroy())
