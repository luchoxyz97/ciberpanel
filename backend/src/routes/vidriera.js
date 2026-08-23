'use strict'

const express = require('express')
const db = require('../db/knex')
const presupuesto = require('../services/presupuesto')
const { ok, asyncHandler } = require('../utils/http')

/**
 * La vidriera: lo que el ciber ofrece, SIN sesión.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ HACE FALTA UN ENDPOINT PARA ESTO
 * ------------------------------------------------------------------------
 *
 * Porque la página de inicio dice precios, y un precio escrito a mano en el
 * frontend es un precio que va a mentir. Los bloques de tiempo se editan desde
 * «Tiempo» del panel; los minutos de la sesión gratis, desde «Topes»; los
 * sistemas que se ofrecen, desde «Plantillas». Tres pantallas que ya existen y
 * que un administrador usa. Si la vidriera no lee de ahí, cada cambio en
 * cualquiera de las tres deja la puerta del negocio anunciando otra cosa --- y
 * nadie se entera, porque la página sigue abriendo perfecto.
 *
 * Es el mismo criterio que ya se aplicó adentro con `minutos_gratis`: estaba
 * escrito a mano en la pantalla del cliente y cambiar el tope dejaba el cartel
 * mintiendo.
 *
 * ------------------------------------------------------------------------
 * QUÉ SE PUBLICA Y QUÉ NO
 * ------------------------------------------------------------------------
 *
 * Se publica lo que cualquiera vería igual entrando: qué sistemas hay, cuánto
 * dura la sesión gratis, qué bloques de tiempo se venden y a cuánto, y con qué
 * tamaño de máquina. Todo eso está a un clic de registrarse, así que esconderlo
 * no protege nada y sí impide que alguien decida antes de dar su correo.
 *
 * NO se publica nada de la ocupación: cuántas máquinas hay libres, cuánta
 * memoria queda, ni la cola. Eso es estado interno del host y sirve para medir
 * la capacidad del negocio desde afuera.
 */

const router = express.Router()

router.get('/', asyncHandler(async (_req, res) => {
  const [bloques, sistemas, gratis, paga] = await Promise.all([
    db('bloques_de_tiempo').where({ enabled: true }).orderBy('sort_order').orderBy('minutos')
      .select('nombre', 'minutos', 'precio'),
    db('os_templates').where({ enabled: true })
      .select('name', 'os_family', 'logo_url', 'min_memory_mb', 'min_disk_gb')
      .orderBy('id'),
    presupuesto.clasePorClave('gratis').catch(() => null),
    presupuesto.clasePorClave('paga').catch(() => null)
  ])

  return ok(res, {
    // `Number` y no el string que devuelve el driver para un DECIMAL: la
    // pantalla los formatea como moneda y `'500.00'` no es un número.
    bloques: bloques.map((b) => ({
      nombre: b.nombre,
      minutos: b.minutos,
      precio: Number(b.precio)
    })),
    sistemas: sistemas.map((s) => ({
      nombre: s.name,
      familia: s.os_family,
      logo: s.logo_url,
      memoria_mb: s.min_memory_mb,
      disco_gb: s.min_disk_gb
    })),
    gratis: gratis && gratis.enabled
      ? { minutos: gratis.minutos_por_sesion, vcpus: gratis.vcpus, memoria_mb: gratis.memoria_mb, disco_gb: gratis.disco_gb }
      : null,
    paga: paga && paga.enabled
      ? { vcpus: paga.vcpus, memoria_mb: paga.memoria_mb, disco_gb: paga.disco_gb, permite_extender: Boolean(paga.permite_extender) }
      : null
  })
}))

module.exports = router
