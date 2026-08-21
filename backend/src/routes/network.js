'use strict'

const express = require('express')
const audit = require('../middleware/audit')
const networkEngine = require('../services/networkEngine')
const { authenticate, authorize } = require('../middleware/auth')
const { ok, asyncHandler } = require('../utils/http')

/**
 * Lo unico que queda de la red administrable: forzar una reconciliacion.
 *
 * El panel de hosting tenia aca el pool de IPs publicas, el interruptor de
 * oferta de direccion dedicada, el cambio de topologia y el *cutover* a
 * deny-by-default -- medio archivo de 27 KB. En el ciber no hay nada de eso que
 * elegir: una NAT, ningun puerto publicado y ninguna direccion que repartir. La
 * unica politica de red es que una PC no alcanza a otra, y no es configurable a
 * proposito.
 *
 * `resync` sobrevive porque es la herramienta de soporte: regenera el ruleset
 * desde la base cuando alguien sospecha que el kernel y el panel dejaron de
 * decir lo mismo. No corre sola -- hay un reconciliador periodico para eso--, la
 * invoca una persona.
 */

const router = express.Router()
router.use(authenticate)

router.post('/resync', authorize('network.resync'), asyncHandler(async (req, res) => {
  await networkEngine.syncAllRules()
  await audit.record(req, { action: 'network.resync', targetType: 'network' })
  return ok(res, { synced: true })
}))

module.exports = router
