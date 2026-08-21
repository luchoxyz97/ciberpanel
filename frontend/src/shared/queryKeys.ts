/**
 * Las claves de react-query del panel, en un solo lugar.
 *
 * No es orden por el orden: las claves escritas a mano en cada página ya
 * causaron un bug real. El buscador global consultaba las mismas colecciones
 * bajo `['search','vms']`, `['search','users']`… mientras el resto del panel
 * invalidaba `['vms']`, `['users']`… Como react-query hace el match por
 * prefijo, esa invalidación **nunca** alcanzaba al buscador: crear o borrar una
 * VM no actualizaba el índice, que seguía ofreciendo la VM borrada hasta que
 * vencieran sus 60 segundos de caché.
 *
 * Con una clave por colección, compartir la caché es el comportamiento por
 * defecto en vez de una coincidencia: abrir el buscador después de haber
 * visitado una página no vuelve a pedir nada.
 *
 * Regla: la misma clave tiene que traer **lo mismo**. Si dos pantallas piden la
 * colección con distintos parámetros, eso va en la clave (como el estado del
 * pool de IPs), no en una clave nueva.
 */

export const qk = {
  vms: ['vms'] as const,
  vm: (id: number) => ['vm', id] as const,
  users: ['users'] as const,
  templates: ['templates'] as const,
  // Prefijo de `templates` a propósito: publicar una plantilla invalida el
  // catálogo, y el catálogo no tiene por qué saber que existen los armados.
  templateBuilds: ['templates', 'builds'] as const,
  templateBuild: (id: number) => ['templates', 'builds', id] as const,
  roles: ['roles'] as const,
  plans: ['plans'] as const,
  bridges: ['bridges'] as const,
  networkOptions: ['network-options'] as const,
  /**
   * El modo de operación del panel (proveedor o laboratorio).
   *
   * Lo consultan pantallas de usuario común y no sólo la de administración: el
   * asistente de alta, el detalle de una VM y hasta el menú preguntan por él
   * antes de ofrecer algo. Una sola clave para que sea UNA consulta compartida
   * y no una por pantalla.
   */
  operationMode: ['operation-mode'] as const,
  /** Las interfaces del host, para el formulario del modo de operación. */
  hostInterfaces: ['host-interfaces'] as const,
  hostCapacity: ['host-capacity'] as const,
  /** Los ISOs del host. Cambian cuando alguien deja un archivo por scp, no solos. */
  hostIsos: ['host-isos'] as const,
  billingSettings: ['billing-settings'] as const,
  /** El saldo del usuario de la sesión. Antes convivía con `['usage', id]`, que traía lo mismo. */
  billingMe: ['billing', 'me'] as const,
  /** `status` vacío = el pool entero, que es lo que muestra la página por defecto. */
  ipPool: (status?: string) => ['ip-pool', status || ''] as const,
  /**
   * Solo para invalidar: react-query matchea por prefijo, así que esta clave
   * alcanza a todas las vistas del pool de una sola vez. Como clave de consulta
   * va `ipPool(status)`, que sí distingue qué trae cada una.
   */
  ipPoolAll: ['ip-pool'] as const,
  /** Estado del interruptor de IP pública dedicada y sus contadores. */
  dedicatedIp: ['dedicated-ip'] as const,
  dedicatedIpPreview: ['dedicated-ip', 'preview'] as const,
  vpnNetworks: ['vpn-networks'] as const,
  vpnNetwork: (id: number) => ['vpn-network', id] as const,
  vpcNetworks: ['vpc-networks'] as const,
  vpcNetwork: (id: number) => ['vpc-network', id] as const,
  vpcNetworksDeVm: (vmId: number) => ['vpc-networks', 'de-vm', vmId] as const,
  vpnPeers: (networkId: number) => ['vpn-peers', networkId] as const,
  promoCodes: ['promo-codes'] as const,
  payments: (params: Record<string, unknown> = {}) => ['payments', params] as const,
  /** Solo para invalidar: react-query matchea por prefijo. */
  paymentsAll: ['payments'] as const,
  payment: (id: number) => ['payment', id] as const,
  paymentMethods: ['payment-methods'] as const,
  promoRedemptions: (id: number) => ['promo-redemptions', id] as const,
  appSettings: ['app-settings'] as const,
  smtpStatus: ['smtp-status'] as const,
  captchaStatus: ['captcha-status'] as const,
  emailTemplates: ['email-templates'] as const,
  /**
   * Los filtros van DENTRO de la clave: dos listados con filtros distintos traen
   * cosas distintas, y compartir clave haría que uno pisara la caché del otro —
   * que es exactamente el bug que explica el encabezado de este archivo.
   */
  supportTickets: (filtros: Record<string, unknown> = {}) => ['support-tickets', filtros] as const,
  /** Solo para invalidar: react-query matchea por prefijo. */
  supportTicketsAll: ['support-tickets'] as const,
  supportTicket: (id: number) => ['support-ticket', id] as const,
  /** Mismo criterio que los tickets: los filtros van DENTRO de la clave. */
  quotes: (filtros: Record<string, unknown> = {}) => ['quotes', filtros] as const,
  /** Solo para invalidar: react-query matchea por prefijo. */
  quotesAll: ['quotes'] as const,
  quote: (id: number) => ['quote', id] as const,
  quotesCatalog: ['quotes-catalog'] as const,
  /**
   * El informe del simulador. El payload entero va en la clave: dos canastas
   * distintas son dos respuestas distintas, y compartir clave haría que el
   * informe de una pisara el de la otra mientras se tipea.
   */
  quotePreview: (payload: unknown) => ['quote-preview', payload] as const
}
