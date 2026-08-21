'use strict'

/**
 * Catalogo de permisos y su asignacion por rol (seccion 4.1 de vpscp.md).
 *
 * Los permisos con sufijo `.own` aplican solo sobre recursos propios del
 * usuario; los `.all` habilitan operar sobre los de cualquiera. La distincion
 * se resuelve en los handlers, no en el middleware.
 */

const PERMISSIONS = {
  'users.read': 'Ver el listado y el detalle de usuarios',
  'users.write': 'Crear y editar usuarios',
  'users.delete': 'Eliminar usuarios',
  // Creditos y planes: reemplazan al viejo sistema de cuotas de recursos.
  'credits.read.own': 'Ver el saldo y los movimientos de creditos propios',
  'credits.read.all': 'Ver el saldo y los movimientos de cualquier usuario',
  'credits.manage': 'Acreditar, ajustar y reembolsar creditos a un usuario',
  // Recargar es del USUARIO y `credits.manage` es del administrador: uno paga
  // por si mismo y el otro acredita a un tercero. Un permiso que sirviera para
  // las dos cosas le daria a cualquiera la lapicera sobre el saldo ajeno.
  'payments.create': 'Comprar creditos por la pasarela de pago',
  'payments.read.own': 'Ver los pagos propios',
  'payments.read.all': 'Ver los pagos de cualquier usuario',
  'promo.redeem': 'Canjear un codigo promocional desde la cuenta',
  'plans.read': 'Ver el catalogo de planes y sus precios',
  'plans.manage': 'Crear, editar y eliminar planes',
  'billing.manage': 'Configurar los precios por unidad y el umbral de suspension',
  'settings.manage': 'Cambiar los ajustes de presentacion del panel (nombre)',
  'roles.read': 'Ver roles y permisos disponibles',
  'roles.assign.admin': 'Crear o promover usuarios con rol Administrador',
  'templates.read': 'Ver el catalogo de plantillas',
  'templates.write': 'Alta, baja y modificacion de plantillas qcow2',
  'vms.read.own': 'Ver las VMs propias',
  'vms.read.all': 'Ver las VMs de cualquier usuario',
  'vms.create': 'Aprovisionar VMs nuevas',
  'vms.update.own': 'Editar las VMs propias',
  'vms.update.all': 'Editar las VMs de cualquier usuario',
  'vms.delete.own': 'Eliminar las VMs propias',
  'vms.delete.all': 'Eliminar las VMs de cualquier usuario',
  'vms.power.own': 'Encender, apagar y reiniciar las VMs propias',
  'vms.power.all': 'Encender, apagar y reiniciar cualquier VM',
  // Reinstalar destruye el disco entero, igual que borrar, pero conserva la IP,
  // el nombre, los puertos publicados y la facturacion. Por eso es un permiso
  // propio y no `vms.update.*`: cambiarle el plan a una VM y formatearla no son
  // la misma clase de operacion.
  'vms.reinstall.own': 'Reinstalar el sistema operativo de las VMs propias',
  'vms.reinstall.all': 'Reinstalar el sistema operativo de cualquier VM',
  // Separado de `vms.update.*` por lo mismo: cambiarle el plan a una VM y
  // cambiarle la contrasena de root no son la misma clase de operacion, y un rol
  // puede querer una sin la otra.
  'vms.password.reset.own': 'Restablecer la contrasena de acceso de las VMs propias',
  'vms.password.reset.all': 'Restablecer la contrasena de acceso de cualquier VM',
  // Montar un ISO no destruye nada -- el disco queda intacto-- pero cambia de
  // que arranca la maquina, asi que tampoco es `vms.power.*`: apagar y encender
  // no decide QUE se ejecuta al encender. Por eso un permiso propio.
  'vms.media.manage.own': 'Montar y expulsar ISOs de arranque en las VMs propias',
  'vms.media.manage.all': 'Montar y expulsar ISOs de arranque en cualquier VM',
  'vms.suspend': 'Suspender o reanudar cualquier VM de forma administrativa',
  'vms.transfer': 'Transferir la propiedad de una VM a otro usuario',
  'console.own': 'Acceder a la consola, al SSH y al RDP de las VMs propias',
  'console.all': 'Acceder a la consola de cualquier VM',
  'audit.read': 'Consultar la bitacora de auditoria',
  // Lo unico que queda de la red administrable. El ciber no tiene topologia que
  // elegir --una NAT, sin puertos publicados ni direcciones que repartir--, asi
  // que no hay nada que configurar: solo forzar que el kernel vuelva a decir lo
  // que dice la base.
  'network.resync': 'Forzar la reconciliacion completa de reglas de red (soporte/debug)',
  // Soporte. `support.manage` es la puerta del EQUIPO: incluye responder,
  // asignar, cambiar estado y escribir notas internas -- que el dueño del ticket
  // no ve nunca.
  'support.read.own': 'Ver los tickets de soporte propios',
  'support.write.own': 'Abrir tickets de soporte y responder los propios',
  'support.read.all': 'Ver los tickets de soporte de cualquier usuario',
  'support.manage': 'Responder, asignar y cerrar tickets de cualquier usuario'
}

const USER_PERMISSIONS = [
  'templates.read',
  'credits.read.own',
  'payments.create',
  'payments.read.own',
  'promo.redeem',
  // El usuario ve el catalogo y los precios: sin eso no puede elegir un plan al
  // crear una VM ni saber cuanto le va a costar.
  'plans.read',
  'vms.read.own',
  'vms.create',
  'vms.update.own',
  'vms.delete.own',
  // Puede borrar su VM entera, asi que negarle reinstalarla seria empujarlo al
  // camino mas destructivo: borrar y volver a crear pierde la IP y los puertos.
  'vms.reinstall.own',
  'vms.password.reset.own',
  'vms.power.own',
  // Mismo criterio que reinstalar: si puede formatear su VM entera, negarle
  // montar un ISO no la protege de nada y solo la deja sin forma de arreglarla
  // -- un live-CD de rescate es justamente lo que se usa cuando el SO no arranca.
  'vms.media.manage.own',
  'console.own',
  // La VPN es una herramienta del usuario, no de infraestructura: arma su red
  // cerrada para llegar a SUS VMs. El aislamiento entre usuarios no depende de
  // este permiso sino de las reglas de nftables por dueno (ver nftGenerator).
  // Mismo criterio que la VPN: decidir cuales de SUS maquinas se hablan entre si
  // es del usuario. Lo que este permiso NO puede hacer es alcanzar la maquina de
  // otro -- eso lo impide la validacion de propiedad de la ruta y, detras, el
  // set por dueno de nftGenerator.
  // Abrir un ticket es lo minimo que tiene que poder hacer cualquiera: sin esto,
  // un usuario con un problema no tiene forma de contarlo desde el panel.
  'support.read.own',
  'support.write.own'
]

const ADMIN_PERMISSIONS = [
  ...USER_PERMISSIONS,
  'users.read',
  'users.write',
  'credits.read.all',
  'credits.manage',
  'payments.read.all',
  'plans.manage',
  'roles.read',
  'templates.write',
  'vms.read.all',
  'vms.update.all',
  'vms.delete.all',
  'vms.reinstall.all',
  'vms.password.reset.all',
  'vms.power.all',
  'vms.media.manage.all',
  'vms.suspend',
  'vms.transfer',
  'console.all',
  'audit.read',
  'network.resync',
  // Atender soporte es exactamente lo que hace un Administrador.
  'support.read.all',
  'support.manage'
  // billing.manage y settings.manage quedan deliberadamente afuera: los precios
  // base y la identidad del panel son exclusivos de Super Administrador. Un
  // Administrador administra planes y acredita saldo, pero no
  // fija cuanto vale una vCPU ni como se llama el producto -- ni decide que el
  // panel deje de entregar direcciones publicas, que le cambia el producto a
  // todos los clientes a la vez.
]

const SUPERADMIN_PERMISSIONS = Object.keys(PERMISSIONS)

const ROLES = [
  {
    slug: 'user',
    name: 'Usuario',
    level: 10,
    description: 'Aprovisiona y gestiona sus propias VMs mientras tenga creditos',
    permissions: USER_PERMISSIONS
  },
  {
    slug: 'admin',
    name: 'Administrador',
    level: 50,
    description: 'Hereda al Usuario y ademas gestiona usuarios, creditos, planes, plantillas y VMs ajenas',
    permissions: ADMIN_PERMISSIONS
  },
  {
    slug: 'superadmin',
    name: 'Super Administrador',
    level: 100,
    description: 'Control total del sistema, incluida la creacion de Administradores',
    permissions: SUPERADMIN_PERMISSIONS
  }
]

module.exports = { PERMISSIONS, ROLES }
