'use strict'

const express = require('express')
const { z } = require('zod')
const db = require('../db/knex')
const audit = require('../middleware/audit')
const hostCapacity = require('../services/hostCapacity')
const config = require('../config')
const isoLibrary = require('../services/isoLibrary')
const { authenticate, authorize, hasPermission } = require('../middleware/auth')
const { validate } = require('../middleware/validate')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Estado y topes de capacidad del host.
 *
 * ------------------------------------------------------------------------
 * DOS PUBLICOS, UN SOLO ENDPOINT
 * ------------------------------------------------------------------------
 *
 * Es el mismo criterio que `GET /network/options` (routes/network.js): el
 * asistente de alta tiene que poder DESHABILITAR un plan y explicar por que, en
 * vez de dejar completar el formulario para fallar con un 409 al confirmar. Para
 * eso le alcanza con saber cuanto queda libre.
 *
 * Cuanto tiene el servidor en total, cuanto hay comprometido y donde estan los
 * topes es informacion de infraestructura: se la damos a quien administra, igual
 * que `free_ips` en `/network/options` solo va para quien tiene `ippool.read`.
 * Al usuario comun, exponerle el inventario del host no le sirve para nada y le
 * dice el tamaño del negocio.
 *
 * Por eso hay un solo endpoint y no dos: el que decide que se ve es el permiso,
 * no la URL. Con dos, el asistente tendria que elegir a cual pegarle segun quien
 * este mirando.
 */

const router = express.Router()
router.use(authenticate)

const topesSchema = z.object({
  enabled: z.boolean().optional(),
  max_vcpus: z.number().int().min(0).optional(),
  max_memory_mb: z.number().int().min(0).optional(),
  max_disk_gb: z.number().int().min(0).optional(),
  min_free_disk_gb: z.number().int().min(0).optional()
}).refine((v) => Object.keys(v).length > 0, { message: 'No hay nada que cambiar' })

router.get('/capacity', authorize('vms.create'), asyncHandler(async (req, res) => {
  const { topes, comprometido, host, disponible } = await hostCapacity.estado()

  const detalle = hasPermission(req.user, 'settings.manage')
    ? { host, comprometido, topes }
    : {}

  return ok(res, {
    enabled: topes.enabled,
    // Con capacidad para nada, el asistente deshabilita el boton entero en vez
    // de deshabilitar plan por plan: no hay ninguno que entre.
    can_create: disponible.vcpus > 0 && disponible.memory_mb > 0 && disponible.disk_gb > 0,
    disponible,
    ...detalle
  })
}))

router.put('/capacity', authorize('settings.manage'), validate(topesSchema), asyncHandler(async (req, res) => {
  await db('capacity_settings').where({ id: 1 }).update({ ...req.body, updated_at: db.fn.now() })
  await audit.record(req, { action: 'capacity.update', targetType: 'settings', details: req.body })

  // El cache de 30 s es de los recursos del HOST, no de los topes -- esos se
  // leen siempre de la base--, asi que no hay nada que invalidar. Se devuelve el
  // estado entero igual para que la pantalla no tenga que pedirlo de nuevo.
  return ok(res, await hostCapacity.estado())
}))

/**
 * Los ISOs que hay para montar.
 *
 * Mismo criterio de autorizacion que el catalogo de plantillas: quien puede
 * crear VMs puede ver que hay para instalarles. Los nombres de archivo no son
 * un secreto y no dicen nada del host mas alla de que sistemas ofrece.
 */
router.get('/isos', authorize('vms.create'), asyncHandler(async (req, res) => {
  const [isos, drivers] = await Promise.all([isoLibrary.list(), isoLibrary.driversIso()])
  return ok(res, {
    isos,
    // Cual es el ISO de drivers virtio y donde esta. Se devuelve resuelto por el
    // servidor y no se deduce en el frontend: la regla es "el `virtio-win*` de
    // nombre mas alto", y tenerla en dos lados garantiza que un dia difieran.
    //
    // La pantalla lo necesita para poder decir QUE archivo se le monto a la VM
    // vacia como segunda unidad, y para avisar cuando NO hay ninguno -- que es
    // el caso en el que un instalador de Windows no va a ver el disco.
    drivers_iso: drivers ? { filename: drivers.split('/').pop(), path: drivers } : null,
    isos_path: config.infra.isosPath
  })
}))

module.exports = router
