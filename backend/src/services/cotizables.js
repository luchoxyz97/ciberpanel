'use strict'

const { z } = require('zod')

const billing = require('./billing')

/**
 * EL REGISTRO DE COSAS QUE SE PUEDEN COTIZAR.
 *
 * Este archivo es el pedido explícito de "que el presupuesto esté hecho pensando
 * en las implementaciones futuras". La idea es simple: **agregar un concepto
 * nuevo tiene que ser una entrada acá y nada más.**
 *
 * Nada de lo que sigue hay que tocar para sumar «backup», «disco extra»,
 * «snapshot» o «plan de soporte»:
 *
 *   - la migración          (`quote_items.kind` es varchar y `config` es JSON)
 *   - `services/quoting.js` (itera este registro, no nombra ningún concepto)
 *   - `routes/quotes.js`    (valida el sobre; el contenido lo valida cada uno)
 *   - `services/quotePdf.js` y el informe (se arman de `describe()` y `rate()`)
 *
 * Lo único que hay del otro lado es un registro espejo en el frontend
 * (`features/quotes/cotizables.tsx`) que aporta el formulario de cada concepto.
 * Eso sí hay que escribirlo, porque cada concepto pide campos distintos; son dos
 * entradas, una por lado, y ningún otro archivo. Y si alguien agrega uno acá y
 * se olvida del formulario, `GET /quotes/catalog` lo devuelve igual y la pantalla
 * lo muestra deshabilitado en vez de romperse.
 *
 * ------------------------------------------------------------------------
 * LA INTERFAZ
 * ------------------------------------------------------------------------
 *
 *   configSchema            zod. Valida SOLO el `config` de este concepto.
 *   permisos(config)        -> string[]. Los permisos que exige ESA configuración.
 *   async resolver(cfg, ctx)-> objeto congelado, sin dependencias de la base.
 *   tarifa(resuelto, st)    PURA. -> { hourly, lines[] }. Delega en `billing`.
 *   describe(resuelto)      -> { titleKey, subtitleKey, vars } para informe y PDF.
 *   validar(ctx)            -> problemas[]. Coherencia con los demás ítems.
 *   relaciones              qué enlaces acepta o emite este concepto.
 *
 * ------------------------------------------------------------------------
 * LA REGLA QUE NO SE NEGOCIA: LA TARIFA NO SE RECALCULA A MANO
 * ------------------------------------------------------------------------
 *
 * `tarifa()` delega en `billing.rateFor` y `billing.vpnNetworkRate`, que son las
 * mismas funciones con las que el panel cobra de verdad. Un presupuesto que no
 * coincide con la factura es peor que no tener presupuesto, y la única manera de
 * garantizar que coincidan es no tener una segunda fórmula. Ya hubo una copia a
 * mano de `rateFor` en el asistente de alta del frontend; no hace falta una
 * tercera.
 */

/** Los permisos son slugs de `config/rbac.js`. */
const SIN_PERMISOS = []

// ---------------------------------------------------------------------------
// Máquina virtual
// ---------------------------------------------------------------------------

const vmConfigSchema = z.object({
  // `null` = a medida. No es otro concepto: es una variante del mismo, y por eso
  // el permiso se decide por CONFIGURACIÓN y no por `kind`.
  plan_id: z.coerce.number().int().min(1).nullable().optional(),
  vcpus: z.coerce.number().int().min(1).max(64).optional(),
  memory_mb: z.coerce.number().int().min(512).max(262144).optional(),
  disk_gb: z.coerce.number().int().min(5).max(4096).optional(),
  public_ip: z.boolean().default(false)
}).refine((v) => v.plan_id || (v.vcpus && v.memory_mb && v.disk_gb), {
  message: 'errors.quotes.vmNeedsPlanOrResources'
})

const vm = {
  kind: 'vm',
  titleKey: 'quotes.kind.vm',
  icon: 'dns',
  configSchema: vmConfigSchema,
  // Recibe enlaces de una red VPN; no emite ninguno.
  relaciones: { entrantes: ['vpn_reaches_vm'], salientes: [] },

  /**
   * Armar una VM con recursos fuera del catálogo es salirse de la lista de
   * precios, y el panel ya exige `plans.manage` para eso en el alta real
   * (`routes/vms.js`). Cotizarlo tiene el mismo criterio: dejar que cualquiera
   * arme su propio tamaño equivale a dejarlo fijar su factura, aunque acá sea
   * sobre papel.
   */
  permisos (config) {
    return config.plan_id ? SIN_PERMISOS : ['plans.manage']
  },

  async resolver (config, { planesPorId }) {
    if (!config.plan_id) {
      return {
        plan: null,
        vcpus: config.vcpus,
        memoryMb: config.memory_mb,
        diskGb: config.disk_gb,
        publicIp: Boolean(config.public_ip)
      }
    }
    const plan = planesPorId.get(Number(config.plan_id))
    if (!plan) return { error: { key: 'errors.quotes.planNotFound', vars: { id: config.plan_id } } }
    // Los recursos salen del PLAN y no del pedido, igual que en el alta: si no,
    // se podría cotizar un plan barato con los recursos de uno caro.
    return {
      plan,
      vcpus: plan.vcpus,
      memoryMb: plan.memory_mb,
      diskGb: plan.disk_gb,
      publicIp: Boolean(config.public_ip)
    }
  },

  tarifa (r, settings) {
    const hourly = billing.rateFor({
      plan: r.plan,
      vcpus: r.vcpus,
      memoryMb: r.memoryMb,
      diskGb: r.diskGb,
      hasPublicIp: r.publicIp
    }, settings)

    // El desglose importa y no es decoración: la IP pública dedicada cuesta casi
    // como un plan chico, y sin verla separada parece que el plan subió de
    // precio. Es el mismo criterio que ya usa el asistente de alta.
    const ip = r.publicIp ? billing.publicIpRate(r.plan, settings) : 0
    const lines = [{
      key: 'compute',
      labelKey: r.plan ? 'quotes.line.plan' : 'quotes.line.compute',
      vars: r.plan ? { plan: r.plan.name } : {},
      hourly: hourly - ip
    }]
    if (ip > 0) lines.push({ key: 'public_ip', labelKey: 'quotes.line.publicIp', vars: {}, hourly: ip })

    return { hourly, lines }
  },

  describe (r) {
    return {
      titleKey: r.plan ? 'quotes.title.vmPlan' : 'quotes.title.vmCustom',
      subtitleKey: 'quotes.specs.vm',
      vars: {
        plan: r.plan ? r.plan.name : '',
        vcpus: r.vcpus,
        ram: (r.memoryMb / 1024).toFixed(r.memoryMb % 1024 === 0 ? 0 : 1),
        disk: r.diskGb,
        network: r.publicIp ? 'quotes.net.public' : 'quotes.net.private'
      }
    }
  },

  /**
   * LA REGLA DEL CASO DE USO: una máquina con IP privada obliga a elegir al
   * menos una red VPN y enlazarla.
   *
   * Es el espejo exacto de la regla que el panel ya aplica al revés
   * (`vpnEligibility.assertPuedeTenerVpn`: una red necesita al menos una máquina
   * privada a la que llegar). Y tiene el mismo fundamento: una VM en NAT
   * compartida no es alcanzable desde internet -- por diseño, no se emite ni un
   * DNAT hacia una IP privada--, así que sin una VPN el cliente estaría
   * presupuestando una máquina a la que no va a poder entrar.
   */
  validar ({ resuelto, entrantes, label }) {
    const problemas = []
    if (!resuelto.publicIp) {
      const redes = entrantes.filter((l) => l.relation === 'vpn_reaches_vm')
      if (redes.length === 0) {
        problemas.push({ key: 'quotes.problem.privateNeedsVpn', vars: { label } })
      }
    }
    return problemas
  }
}

// ---------------------------------------------------------------------------
// Red VPN
// ---------------------------------------------------------------------------

const vpn = {
  kind: 'vpn_network',
  titleKey: 'quotes.kind.vpnNetwork',
  icon: 'vpn_key',
  configSchema: z.object({}).passthrough(),
  relaciones: { entrantes: [], salientes: ['vpn_reaches_vm'] },

  permisos () { return SIN_PERMISOS },

  async resolver () { return {} },

  /**
   * SE COBRA POR RED, NO POR MÁQUINA ALCANZADA.
   *
   * Es la trampa obvia de este módulo y conviene dejarla escrita: la
   * implementación ingenua cobraría la red una vez por cada VM enlazada e
   * inflaría el presupuesto. El panel cobra por red porque lo que reserva un
   * bloque del rango finito y escribe peers en el kernel del host es la red; el
   * integrante es un archivo `.conf`, y la máquina alcanzada no agrega costo.
   */
  tarifa (_r, settings) {
    const hourly = billing.vpnNetworkRate(settings)
    return { hourly, lines: [{ key: 'vpn', labelKey: 'quotes.line.vpnNetwork', vars: {}, hourly }] }
  },

  describe () {
    return { titleKey: 'quotes.title.vpnNetwork', subtitleKey: 'quotes.specs.vpnNetwork', vars: {} }
  },

  /**
   * Una red sin ninguna máquina enlazada es un AVISO y no un error: es plata que
   * el cliente pagaría por algo que no le sirve -- exactamente lo que el panel
   * considera inútil en el mundo real-- pero cotizarla no rompe nada, y bloquear
   * el presupuesto por eso sería tratar al usuario como si no supiera lo que
   * está armando.
   */
  validar ({ salientes, label }) {
    const avisos = []
    if (salientes.filter((l) => l.relation === 'vpn_reaches_vm').length === 0) {
      avisos.push({ key: 'quotes.warning.vpnReachesNothing', vars: { label } })
    }
    return avisos
  }
}

// ---------------------------------------------------------------------------

const COTIZABLES = { vm, vpn_network: vpn }

/** El cotizable de un `kind`, o `null` si nadie lo registró. */
function get (kind) {
  return Object.prototype.hasOwnProperty.call(COTIZABLES, kind) ? COTIZABLES[kind] : null
}

/**
 * El catálogo tal como lo ve UN usuario: cada concepto con `allowed` ya resuelto
 * contra sus permisos.
 *
 * Se resuelve acá y no en el frontend para que la pantalla no tenga que replicar
 * la regla de qué exige cada cosa -- que es justo donde una copia se
 * desincroniza. `permisos()` se consulta con la configuración más permisiva de
 * cada concepto (para la VM, la de "a medida"), así que `allowed: false` quiere
 * decir "hay variantes de esto que no podés pedir", no "esto no existe".
 */
function catalogo (tienePermiso) {
  return Object.values(COTIZABLES).map((c) => {
    // Con `{}`, cada concepto responde por su variante MÁS exigente (para la VM,
    // la de recursos a medida).
    const faltan = c.permisos({}).filter((p) => !tienePermiso(p))
    return {
      kind: c.kind,
      title_key: c.titleKey,
      icon: c.icon,
      relations: c.relaciones,
      // Un concepto sólo se deshabilita entero si NINGUNA de sus variantes es
      // pedible. La VM tiene una variante sin permisos (elegir un plan del
      // catálogo), así que siempre está disponible; lo que se acota adentro es
      // la opción "a medida", y de eso avisa `custom_allowed`.
      allowed: true,
      restricted_permissions: faltan,
      custom_allowed: faltan.length === 0
    }
  })
}

module.exports = { COTIZABLES, get, catalogo }
