'use strict'

const express = require('express')
const { z } = require('zod')

const db = require('../db/knex')
const audit = require('../middleware/audit')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Ajustes de presentacion del panel.
 *
 * La LECTURA es publica y sin autenticar, y eso es deliberado: la pantalla de
 * login muestra el nombre del panel, y la de cuenta suspendida el correo de
 * contacto -- los dos hacen falta ANTES de tener token, o justamente cuando ya
 * no se va a tener ninguno. Lo unico que expone es como se llama el producto y
 * a donde escribir: nada que proteger, y quien llego a la pagina ya lo esta
 * viendo.
 *
 * La ESCRITURA es exclusiva de superadmin: el nombre es la identidad del
 * producto, no una preferencia de operacion.
 */

const router = express.Router()

const settingsSchema = z.object({
  panel_name: z.string().min(1).max(64),
  // El campo vacio se guarda como NULL, no como cadena vacia: es lo que le
  // permite a la pantalla de suspension decidir entre mostrar un enlace de
  // correo o el texto generico, sin tener que adivinar.
  support_email: z.union([
    z.literal('').transform(() => null),
    z.null(),
    z.string().email('Correo invalido').max(190)
  ]).optional()
})

async function current () {
  const row = await db('app_settings').where({ id: 1 }).first()
  // Sin fila (base a medio migrar) se devuelve el valor por defecto en vez de
  // reventar: que el panel no tenga nombre no puede impedir que se pueda entrar.
  return {
    panel_name: row ? row.panel_name : 'VPS Control Panel',
    support_email: (row && row.support_email) || null
  }
}

router.get('/public', asyncHandler(async (_req, res) => ok(res, await current())))

router.get('/', authenticate, authorize('settings.manage'), asyncHandler(async (_req, res) => ok(res, await current())))

router.put('/', authenticate, authorize('settings.manage'), validate(settingsSchema), asyncHandler(async (req, res) => {
  await db('app_settings').where({ id: 1 }).update({ ...req.body, updated_at: db.fn.now() })
  await audit.record(req, { action: 'settings.update', targetType: 'settings', details: req.body })
  return ok(res, await current())
}))

module.exports = router
