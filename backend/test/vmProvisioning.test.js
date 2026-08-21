'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const vmProvisioning = require('../src/services/vmProvisioning')

const { pidePublica, clasificarParaMigracion } = vmProvisioning

/**
 * Las reglas puras de `vmProvisioning`. El resto del modulo toca libvirt,
 * `qemu-img` y la base, y no se puede probar sin el host: lo que si se puede
 * -- y es donde estuvo el bug-- son las decisiones.
 */

const NAT = { mode: 'nat_shared' }
const LEGACY = { mode: 'dedicated_ip' }
const corriendo = (extra) => ({ last_known_state: 'running', ip_pool_id: 3, ...extra })

