'use strict'

const express = require('express')
const db = require('../db/knex')
const { authenticate } = require('../middleware/auth')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Los bloques de tiempo que se venden, y el saldo del que mira.
 *
 * El saldo se devuelve **en minutos y ya redondeado a la baja**: "tenés 47
 * minutos" es lo que el cliente entiende, y `46.8333` en pantalla no le agrega
 * informacion a nadie. A la baja y no al mas cercano porque prometer de menos y
 * cumplir es mejor que al reves.
 */

const router = express.Router()
router.use(authenticate)

router.get('/bloques', asyncHandler(async (_req, res) => {
  const bloques = await db('bloques_de_tiempo').where({ enabled: true }).orderBy('sort_order')
  return ok(res, bloques.map((b) => ({
    id: b.id,
    nombre: b.nombre,
    minutos: b.minutos,
    precio: Number(b.precio),
    // El precio por minuto lo calcula la pantalla a partir de estos dos, y no se
    // guarda: una tercera columna derivada de las otras dos es una que se
    // desincroniza el dia que alguien cambia el precio y se olvida.
    por_minuto: Number((Number(b.precio) / b.minutos).toFixed(2))
  })))
}))

router.get('/saldo', asyncHandler(async (req, res) => {
  const u = await db('users').where({ id: req.user.id }).first()
  return ok(res, {
    minutos: Math.floor(Number(u.minutos)),
    minutos_exactos: Number(u.minutos),
    windows_habilitado: Boolean(u.windows_habilitado)
  })
}))

module.exports = router
