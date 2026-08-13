'use strict'

/**
 * Catalogo de mensajes de error del backend, en los dos idiomas.
 *
 * ------------------------------------------------------------------------
 * POR QUE ESTO EXISTE Y POR QUE NO ALCANZABA CON EL `code`
 * ------------------------------------------------------------------------
 *
 * Hay 131 llamadas a `ApiError.*` en `src/` con unos 40 textos distintos, pero
 * solo SIETE `code`s: `routes/vms.js` por si solo tiene 23 problemas diferentes
 * que llegan todos como `CONFLICT`. O sea que traducir en el frontend "por
 * codigo" es imposible sin darle antes a cada error una identidad propia -- y
 * ese trabajo es el mismo se traduzca donde se traduzca.
 *
 * Se eligio renderizar en el SERVIDOR por tres motivos concretos:
 *
 * 1. `errorMessage()` y `erroresPorCampo()` del panel no se tocan. Su docblock
 *    dice que "el mensaje del backend gana siempre que exista", y sigue siendo
 *    verdad: cero cambios en los ~40 sitios que los llaman, y cero riesgo de que
 *    una pantalla muestre una clave cruda porque alguien olvido registrar un
 *    codigo nuevo.
 * 2. Los `details[].message` de zod se traducen por el mismo camino, asi que los
 *    errores colgados de cada campo del formulario quedan resueltos gratis.
 * 3. El idioma se resuelve en UN solo lugar (el request). Traducir en el sitio
 *    del `throw` obligaria a pasar `locale` por las firmas de
 *    `vmProvisioning.js` (23 sitios), `networkEngine.js` (12), `billing.js` y
 *    los allocators -- que NO tienen `req` y nunca lo van a tener.
 *
 * Igual se emite `message_key` en el cuerpo del error, asi que un cliente que
 * mañana quiera renderizar por su cuenta puede hacerlo sin otra migracion.
 *
 * ------------------------------------------------------------------------
 * ALCANCE
 * ------------------------------------------------------------------------
 *
 * Estan tecleados los que un usuario NORMAL puede disparar. Los ~95 restantes
 * -- bridges, cutover, pool de IPs, allocators-- solo los alcanza un superadmin
 * operando infraestructura, y quedan en español: agregarlos despues es sumar una
 * clave acá, sin migracion ni cambio de contrato.
 *
 * Los textos llevan `{variables}` entre llaves simples, igual que el catalogo
 * del frontend.
 */

const MESSAGES = {
  es: {
    // --- Sesion y cuenta ---
    'errors.auth.invalidCredentials': 'Email o contraseña incorrectos',
    'errors.auth.missingHeader': 'Falta el encabezado Authorization: Bearer <token>',
    'errors.auth.tokenExpired': 'El token expiró',
    'errors.auth.tokenInvalid': 'Token inválido',
    'errors.auth.userGone': 'El usuario ya no existe',
    'errors.auth.suspended': 'La cuenta está suspendida',
    'errors.auth.emailNotVerified': 'Falta verificar el correo de la cuenta',
    'errors.auth.refreshInvalid': 'La sesión expiró. Entrá de nuevo.',
    'errors.auth.forbidden': 'No tenés permisos para esta operación',
    'errors.auth.needsPermission': 'Se requiere el permiso "{permiso}"',
    'errors.auth.registrationClosed': 'El registro público no está habilitado en este panel',
    'errors.auth.linkInvalid': 'El enlace no es válido, ya se usó o venció. Pedí uno nuevo.',
    'errors.auth.currentPasswordWrong': 'La contraseña actual no es correcta',
    'errors.auth.samePassword': 'La contraseña nueva tiene que ser distinta de la actual',
    'errors.auth.domainNotAllowed': 'Por ahora solo aceptamos cuentas de: {dominios}',
    'errors.auth.promoInvalid': 'El código promocional no existe, ya venció o se agotó',
    // Un solo mensaje para todos los motivos: decirle a un bot si falló por
    // puntaje, por acción o por dominio es contarle cómo afinar el próximo
    // intento. El detalle queda en el log del servidor.
    'errors.captcha.failed': 'No pudimos verificar que no seas un robot. Recargá la página y probá de nuevo.',

    // --- Validacion y protocolo ---
    'errors.validation.invalidData': 'Datos inválidos',
    'errors.validation.email': 'Correo inválido',
    'errors.validation.passwordRequired': 'Escribí tu contraseña',
    'errors.validation.passwordMin': 'La contraseña debe tener al menos {min} caracteres',
    'errors.validation.nameRequired': 'El nombre es obligatorio',
    'errors.validation.tokenMissing': 'Falta el token',
    'errors.validation.currentPasswordMissing': 'Falta la contraseña actual',
    'errors.http.notFound': 'Recurso no encontrado',
    'errors.http.invalidJson': 'El cuerpo del pedido no es JSON válido',
    'errors.http.payloadTooLarge': 'El pedido es demasiado grande',
    'errors.http.rateLimited': 'Demasiados intentos, esperá unos minutos',
    'errors.http.internal': 'Error interno del servidor',
    'errors.db.duplicate': 'Ya existe un registro con esos datos',
    'errors.db.referenced': 'No se puede completar: hay otros datos que dependen de esto',

    // --- Saldo ---
    // Sin nombrar el periodo: lo exigido es un ciclo de cobro, que es
    // configurable (`BILLING_CYCLE_INTERVAL_MS`). Decia "para una hora" y ademas
    // de quedar viejo describia mal lo que pedia. `{necesario}` ya trae la cifra.
    'errors.credits.insufficient': 'Saldo insuficiente: hacen falta al menos {necesario} {moneda} y hay {disponible} disponibles',
    'errors.credits.mustBePositive': 'Saldo insuficiente: hay {saldo} {moneda} y hace falta superar {limite} para volver a habilitar el servicio',

    // --- Pagos y codigos promocionales ---
    'errors.payments.notConfigured': 'La compra de créditos no está configurada en este panel: falta {faltan} en el backend.',
    'errors.payments.priceNotSet': 'Todavía no hay un precio del crédito configurado, así que no se puede comprar saldo. Escribinos y lo resolvemos.',
    'errors.payments.gatewayFailed': 'No pudimos conectarnos con Mercado Pago. Probá de nuevo en unos minutos.',
    'errors.payments.creditsPositive': 'La cantidad de créditos tiene que ser mayor a cero',
    'errors.payments.belowMin': 'La recarga mínima es de {min} créditos',
    'errors.payments.aboveMax': 'La recarga máxima es de {max} créditos',
    'errors.payments.amountTooSmall': 'El importe resultante es demasiado chico para cobrarlo',
    'errors.payments.notFound': 'No existe el pago {id}',
    'errors.payments.notRetryable': 'Este pago ya no está pendiente, así que no hay nada que retomar',
    'errors.payments.noCheckout': 'Este pago nunca llegó a generar un checkout en Mercado Pago',
    'errors.payments.checkoutGone': 'Mercado Pago ya no reconoce este checkout. Generá una recarga nueva.',
    'errors.payments.checkoutExpired': 'Este checkout venció. Generá una recarga nueva y vas a poder pagarla.',
    // No nombra la pasarela ni dice "falta configurar": apagarla es una decisión
    // deliberada del operador, y mandar al usuario a reportar un problema de
    // configuración que no existe sólo genera un ticket inútil.
    'errors.payments.gatewayDisabled': 'Este panel no está cobrando por pasarela de pago en este momento. Entrá a «Cargar saldo» y vas a ver cómo pedir la recarga.',
    // A diferencia del canje del registro, acá el mensaje SÍ dice qué pasó: el
    // usuario ya tiene sesión, así que no hay ninguna cuenta que enumerar.
    'errors.promo.invalid': 'Ese código no existe, ya venció o se agotó',
    'errors.promo.alreadyUsed': 'Ya canjeaste ese código',
    'errors.promo.limitReached': 'Ya usaste ese código todas las veces permitidas',

    // --- Maquinas virtuales ---
    'errors.vm.notFound': 'No existe la máquina {id}',
    'errors.vm.mustBeOff': 'La máquina tiene que estar apagada para esta operación',
    'errors.vm.suspended': 'La VM está suspendida administrativamente: no se puede encender',
    'errors.vm.nameTaken': 'Ya existe una máquina llamada "{nombre}"',
    'errors.vm.diskShrink': 'El disco no se puede achicar',
    'errors.vm.needsPlan': 'Hay que elegir un plan',
    // Tres frases y en este orden, porque un bloqueo sin salida se lee como una
    // pared: primero la puerta que se abre sola (pagar), despues la que abre una
    // persona (soporte), y al final que la maquina NO queda incomunicada
    // mientras tanto -- sin esa ultima linea el mensaje sugiere que sin IP
    // publica no se puede hacer nada, que es falso: se llega por la consola del
    // panel y por VPN, y ahi la VM esta abierta en todos sus puertos.
    // NO nombra la pasarela. `topup_mode` puede tenerla apagada, y entonces
    // "recargá por Mercado Pago" manda a la persona a una pantalla donde eso no
    // existe. La única que sabe qué canales hay es «Cargar saldo», así que el
    // mensaje delega ahí en vez de prometer un medio concreto.
    'errors.vm.trialNoPublicIp': 'Las IP públicas dedicadas se habilitan con la primera recarga de créditos acreditada en tu cuenta. Entrá a «Cargar saldo» y ahí vas a ver las formas de recarga disponibles en este panel. Si de verdad necesitás una antes, abrí un ticket de soporte y la reservamos a mano. Mientras tanto tu máquina no queda aislada: entrás por la consola del panel y por VPN, con todos sus puertos.',
    // A propósito NO dice «esperá a que se libere una»: el pool puede estar
    // lleno y la respuesta sería la misma. Acá no hay nada que el usuario pueda
    // hacer ni nada que esperar solo, así que lo único útil es decirle que
    // pregunte, y que su máquina sigue siendo alcanzable igual.
    'errors.vm.publicIpOfferingDisabled': 'Este panel no está entregando IP públicas dedicadas por el momento. No es un problema de tu cuenta ni de saldo: es una decisión del operador, así que esperar no lo destraba. Si necesitás una, abrí un ticket de soporte y te contamos cuándo vuelven a estar disponibles. Tu máquina no queda aislada: entrás por la consola del panel y por VPN, con todos sus puertos.',
    // Hermano del de arriba y DELIBERADAMENTE distinto. Aquel dice «por el
    // momento», porque el operador puede volver a encender la oferta; este no
    // puede decir eso sin mentir: en un panel que corre sobre una red privada no
    // hay direcciones públicas que administrar, así que no hay nada que esperar
    // ni ticket que abrir. Lo que sí hay es la forma de llegar igual, y eso es
    // lo único accionable que se le puede dar a quien lee.
    'errors.vm.publicIpNotInHomelab': 'Este panel funciona sobre una red privada, así que no reparte IP públicas: no hay ninguna que pedir ni que esperar. Se llega a tus máquinas por la consola del panel, por VPN, y por los puertos que publiques —que salen en la dirección del servidor dentro de la red, no en internet.',
    // Mismo criterio que el de arriba: el tope con su numero, y las DOS formas de
    // salir. La primera es la que nadie adivina -- que borrar la que ya tenes
    // libera el lugar-- porque el mensaje se lee justo cuando la persona esta
    // convencida de que le falta algo que comprar.
    'errors.vm.trialMaxVms': 'Las cuentas de prueba pueden tener hasta {tope} máquina(s) al mismo tiempo, y ya llegaste a ese límite. Podés borrar una de las que tenés para hacer lugar, o cargar saldo: con la primera recarga acreditada la cuenta deja de ser de prueba y el tope desaparece. En «Cargar saldo» están las formas de recarga que ofrece este panel.',
    // Nombra el plan porque el usuario está mirando una lista de varios y tiene
    // que saber cuál le rebotó, y dice que los otros SÍ están disponibles: sin esa
    // frase el mensaje se lee como "no podés crear nada".
    'errors.vm.trialPlanNotAllowed': 'El plan "{plan}" no está disponible para cuentas de prueba. Podés elegir cualquiera de los que sí lo están, o cargar saldo: con la primera recarga acreditada la cuenta deja de ser de prueba y se te habilita el catálogo completo. En «Cargar saldo» están las formas de recarga que ofrece este panel.',

    // --- Capacidad del host ---
    // El mensaje nombra el recurso y los dos numeros. "No hay capacidad" a
    // secas obliga a quien lo lee a abrir la base para saber que le falta.
    'errors.capacity.vcpus': 'El servidor no tiene tantos vCPU libres: pedís {piden} y quedan {disponible}',
    'errors.capacity.memory': 'El servidor no tiene tanta memoria libre: pedís {piden} MB y quedan {disponible} MB',
    'errors.capacity.disk': 'El servidor no tiene tanto disco libre: pedís {piden} GB y quedan {disponible} GB',
    'errors.capacity.diskFree': 'No queda espacio real suficiente en el disco del servidor: pedís {piden} GB y hay {disponible} GB por encima del mínimo reservado',

    // Lo lee un administrador, no un cliente, así que dice dónde está la perilla
    // en vez de mandarlo a soporte: el que ve este error es el que puede
    // cambiarlo. Nombra el efecto de volver a proveedor —el pool sigue ahí— para
    // que nadie crea que alternar de modo le borró las direcciones cargadas.
    'errors.network.poolNotInHomelab': 'Este panel está en modo laboratorio: no administra direcciones IP públicas, así que el pool no se usa. Lo que ya estaba cargado sigue guardado y vuelve a estar disponible si cambiás el modo a proveedor, en Administración → Ajustes → Modo de operación.',

    // --- VPN ---
    'errors.vpn.needsKeySecret': 'Falta configurar VPN_KEY_SECRET en el backend: sin esa clave no se pueden guardar las credenciales de los integrantes.',
    'errors.vpn.needsPrivateVm': 'La VPN sirve para llegar a tus máquinas privadas y no tenés ninguna activa. Creá una máquina con red privada (o reanudá una suspendida) y volvé a intentar.',
    'errors.vpn.networkSuspended': 'La red "{nombre}" está suspendida ({motivo}): no se pueden agregar integrantes hasta que vuelva a habilitarse.',
    'errors.vpn.nameTaken': 'Ya tenés una red VPN llamada "{nombre}"',
    'errors.vpn.noBlocksLeft': 'No quedan bloques libres en el rango de la VPN',
    'errors.vpn.noAddressesLeft': 'La red "{nombre}" no tiene direcciones libres para otro integrante',
    'errors.vpn.vmNotYours': 'Estas máquinas no existen, no pertenecen al dueño de la red o no tienen red privada: {ids}',

    // --- Presupuestos ---
    'errors.quotes.notFound': 'No existe el presupuesto {id}',
    'errors.quotes.unknownKind': 'No se puede cotizar "{kind}": no es un concepto que el panel conozca',
    'errors.quotes.badConfig': 'La configuración del ítem "{ref}" no es válida',
    'errors.quotes.vmNeedsPlanOrResources': 'Cada máquina tiene que llevar un plan del catálogo, o los tres recursos (vCPU, memoria y disco)',
    'errors.quotes.planNotFound': 'El plan {id} ya no existe en el catálogo',
    'errors.quotes.customNeedsPermission': 'Cotizar recursos fuera del catálogo requiere el permiso para administrar planes',
    'errors.quotes.hasProblems': 'El presupuesto todavía tiene cosas por resolver, así que no se guardó',
    'errors.quotes.duplicatedRef': 'Hay dos ítems con la misma referencia en el presupuesto',
    'errors.quotes.linkToNowhere': 'Un enlace apunta a un ítem que no está en el presupuesto',
    'errors.quotes.selfLink': 'Un ítem no se puede enlazar consigo mismo',

    // --- Soporte ---
    'errors.support.notFound': 'No existe el ticket {id}',
    'errors.support.onlyClose': 'Sobre un ticket propio solo podés cerrarlo',
    'errors.support.staffOnly': 'Solo el equipo de soporte puede cambiar "{campo}"',
    'errors.support.vmNotYours': 'Esa máquina no existe o no es tuya',
    'errors.support.attachmentNotFound': 'No existe ese adjunto',
    'errors.support.tooManyAttachments': 'Se pueden adjuntar hasta {max} archivos por mensaje',
    'errors.support.attachmentsTooHeavy': 'Los adjuntos juntos son demasiado grandes: probá con menos, o más chicos',
    'errors.support.attachmentTooHeavy': 'Cada archivo puede pesar hasta {max} MB',
    'errors.support.attachmentEmpty': 'El adjunto está vacío',
    'errors.support.tipoNoPermitido': 'Solo se pueden adjuntar archivos {tipos}',
    'errors.support.mimeMismatch': 'Un adjunto dice ser {declarado} pero en realidad es {real}',

    // --- Correo ---
    'errors.mail.notConfigured': 'Falta configurar el correo saliente en el .env del backend ({faltan}): sin eso el panel no puede enviar ningún correo.',
    'errors.mail.invalidRecipient': 'La dirección de correo "{email}" no es válida',

    // --- Textos del PDF de un presupuesto ---------------------------------
    //
    // No son errores, pero viven acá por el mismo motivo que todo lo demás: el
    // PDF lo arma el SERVIDOR, así que su idioma se resuelve donde se resuelve
    // el del pedido. Los rótulos de cada ítem se guardan como CLAVE en
    // `quote_items.breakdown` justamente para que se traduzcan en este momento
    // y no en el de guardar.
    'quotes.pdf.title': 'Presupuesto',
    'quotes.pdf.for': 'Para',
    'quotes.pdf.period': 'Período cotizado',
    'quotes.pdf.periodValue': '{count} {unit} ({hours} horas)',
    'quotes.pdf.concept': 'Concepto',
    'quotes.pdf.qty': 'Cant.',
    'quotes.pdf.perHour': 'Por hora',
    'quotes.pdf.periodTotal': 'Total',
    'quotes.pdf.reaches': 'Alcanza a: {machines}',
    'quotes.pdf.hourlyTotal': 'Total por hora',
    'quotes.pdf.totalFor': 'Total por {count} {unit}',
    'quotes.pdf.requiredCredits': 'Créditos a cargar',
    'quotes.pdf.enoughBalance': 'Te alcanza con el saldo que tenés',
    'quotes.pdf.balanceNote': 'Saldo actual: {balance}',
    'quotes.pdf.equivalences': 'El mismo pedido, en otros períodos',
    'quotes.pdf.notes': 'Notas',
    'quotes.pdf.disclaimer': 'Los precios son los vigentes al {date} y quedaron congelados en este documento. La tarifa de cada recurso se fija al crearlo y no cambia después. Este presupuesto no reserva recursos ni compromete disponibilidad.',
    'quotes.pdf.contact': 'Consultas: {email}',
    'quotes.pdf.page': 'Página {n} de {total}',

    'common.period.minute_one': 'minuto',
    'common.period.minute_other': 'minutos',
    'common.period.hour_one': 'hora',
    'common.period.hour_other': 'horas',
    'common.period.day_one': 'día',
    'common.period.day_other': 'días',
    'common.period.month_one': 'mes',
    'common.period.month_other': 'meses',
    'common.period.year_one': 'año',
    'common.period.year_other': 'años',

    'quotes.kind.vm': 'Máquina virtual',
    'quotes.kind.vpnNetwork': 'Red VPN',
    'quotes.title.vmPlan': 'plan {plan}',
    'quotes.title.vmCustom': 'recursos a medida',
    'quotes.title.vpnNetwork': 'red VPN de acceso',
    'quotes.specs.vm': '{vcpus} vCPU · {ram} GB RAM · {disk} GB de disco · {network}',
    'quotes.specs.vpnNetwork': 'Hasta 14 integrantes · se cobra por red, no por integrante',
    'quotes.net.public': 'IP pública dedicada',
    'quotes.net.private': 'IP privada (NAT compartida)',
    'quotes.line.plan': 'Cómputo del plan {plan}',
    'quotes.line.compute': 'Cómputo (vCPU, memoria y disco)',
    'quotes.line.publicIp': 'IP pública dedicada',
    'quotes.line.vpnNetwork': 'Red VPN'
  },

  en: {
    'errors.auth.invalidCredentials': 'Wrong email or password',
    'errors.auth.missingHeader': 'Missing Authorization: Bearer <token> header',
    'errors.auth.tokenExpired': 'The token expired',
    'errors.auth.tokenInvalid': 'Invalid token',
    'errors.auth.userGone': 'That user no longer exists',
    'errors.auth.suspended': 'This account is suspended',
    'errors.auth.emailNotVerified': 'This account still needs its email verified',
    'errors.auth.refreshInvalid': 'Your session expired. Sign in again.',
    'errors.auth.forbidden': "You don't have permission for this operation",
    'errors.auth.needsPermission': 'The "{permiso}" permission is required',
    'errors.auth.registrationClosed': 'Public sign-up is not enabled on this panel',
    'errors.auth.linkInvalid': 'This link is invalid, already used or expired. Request a new one.',
    'errors.auth.currentPasswordWrong': 'The current password is not correct',
    'errors.auth.samePassword': 'The new password has to be different from the current one',
    'errors.auth.domainNotAllowed': 'For now we only accept accounts from: {dominios}',
    'errors.auth.promoInvalid': "That promo code doesn't exist, expired or ran out",
    'errors.captcha.failed': "We could not verify that you are not a robot. Reload the page and try again.",

    'errors.validation.invalidData': 'Invalid data',
    'errors.validation.email': 'Invalid email',
    'errors.validation.passwordRequired': 'Enter your password',
    'errors.validation.passwordMin': 'The password must be at least {min} characters long',
    'errors.validation.nameRequired': 'Your name is required',
    'errors.validation.tokenMissing': 'The token is missing',
    'errors.validation.currentPasswordMissing': 'The current password is missing',
    'errors.http.notFound': 'Resource not found',
    'errors.http.invalidJson': 'The request body is not valid JSON',
    'errors.http.payloadTooLarge': 'The request is too large',
    'errors.http.rateLimited': 'Too many attempts, wait a few minutes',
    'errors.http.internal': 'Internal server error',
    'errors.db.duplicate': 'A record with that data already exists',
    'errors.db.referenced': "Can't complete: other data depends on this",

    'errors.credits.insufficient': 'Not enough credits: at least {necesario} {moneda} are needed and {disponible} are available',
    'errors.credits.mustBePositive': 'Not enough credits: there are {saldo} {moneda} and the balance has to be above {limite} to re-enable the service',

    'errors.payments.notConfigured': 'Credit purchases are not configured on this panel: {faltan} is missing on the backend.',
    'errors.payments.priceNotSet': 'There is no credit price configured yet, so credits cannot be purchased. Get in touch and we will sort it out.',
    'errors.payments.gatewayFailed': 'We could not reach Mercado Pago. Try again in a few minutes.',
    'errors.payments.creditsPositive': 'The amount of credits has to be greater than zero',
    'errors.payments.belowMin': 'The minimum top-up is {min} credits',
    'errors.payments.aboveMax': 'The maximum top-up is {max} credits',
    'errors.payments.amountTooSmall': 'The resulting amount is too small to charge',
    'errors.payments.notFound': 'There is no payment {id}',
    'errors.payments.notRetryable': 'This payment is no longer pending, so there is nothing to resume',
    'errors.payments.noCheckout': 'This payment never got as far as creating a Mercado Pago checkout',
    'errors.payments.checkoutGone': 'Mercado Pago no longer recognises this checkout. Start a new top-up.',
    'errors.payments.checkoutExpired': 'This checkout expired. Start a new top-up and you will be able to pay it.',
    'errors.payments.gatewayDisabled': 'This panel is not charging through a payment gateway at the moment. Go to «Add credits» and you will see how to request a top-up.',
    'errors.promo.invalid': 'That code does not exist, has expired or has run out',
    'errors.promo.alreadyUsed': 'You already redeemed that code',
    'errors.promo.limitReached': 'You already used that code as many times as allowed',

    'errors.vm.notFound': 'There is no machine {id}',
    'errors.vm.mustBeOff': 'The machine has to be powered off for this operation',
    'errors.vm.suspended': 'This VM is administratively suspended: it cannot be started',
    'errors.vm.nameTaken': 'A machine named "{nombre}" already exists',
    'errors.vm.diskShrink': 'The disk cannot be shrunk',
    'errors.vm.needsPlan': 'You have to choose a plan',
    'errors.vm.trialNoPublicIp': 'Dedicated public IPs unlock with the first credit top-up credited to your account. Go to «Add credits» and you will see the top-up options this panel offers. If you genuinely need one sooner, open a support ticket and we will reserve it by hand. In the meantime your machine is not cut off: you reach it through the panel console and over VPN, on every port.',
    'errors.vm.publicIpOfferingDisabled': 'This panel is not handing out dedicated public IPs at the moment. It is not about your account or your balance: it is an operator decision, so waiting will not unblock it. If you need one, open a support ticket and we will tell you when they are available again. Your machine is not cut off: you reach it through the panel console and over VPN, on every port.',
    'errors.vm.publicIpNotInHomelab': 'This panel runs on a private network, so it does not hand out public IPs: there is none to request and none to wait for. You reach your machines through the panel console, over VPN, and on the ports you publish — which show up on the server address inside the network, not on the internet.',
    'errors.vm.trialMaxVms': 'Trial accounts can have up to {tope} machine(s) at a time, and you have reached that limit. You can delete one of the machines you already have to make room, or add credits: with the first credited top-up the account stops being a trial and the limit goes away. «Add credits» lists the top-up options this panel offers.',
    'errors.vm.trialPlanNotAllowed': 'The "{plan}" plan is not available to trial accounts. You can pick any of the ones that are, or add credits: with the first credited top-up the account stops being a trial and the full catalogue opens up. «Add credits» lists the top-up options this panel offers.',

    'errors.capacity.vcpus': 'The server does not have that many free vCPUs: you asked for {piden} and {disponible} are left',
    'errors.capacity.memory': 'The server does not have that much free memory: you asked for {piden} MB and {disponible} MB are left',
    'errors.capacity.disk': 'The server does not have that much free disk: you asked for {piden} GB and {disponible} GB are left',
    'errors.capacity.diskFree': 'There is not enough real free space on the server disk: you asked for {piden} GB and there are {disponible} GB above the reserved minimum',

    'errors.network.poolNotInHomelab': 'This panel is in lab mode: it does not manage public IP addresses, so the pool is unused. Whatever was already loaded stays saved and becomes available again if you switch the mode back to provider, under Administration → Settings → Operation mode.',

    'errors.vpn.needsKeySecret': 'VPN_KEY_SECRET is not configured on the backend: without that key member credentials cannot be stored.',
    'errors.vpn.needsPrivateVm': "A VPN exists to reach your private machines and you don't have any active. Create a machine with a private address (or resume a suspended one) and try again.",
    'errors.vpn.networkSuspended': 'Network "{nombre}" is suspended ({motivo}): members cannot be added until it is enabled again.',
    'errors.vpn.nameTaken': 'You already have a VPN network named "{nombre}"',
    'errors.vpn.noBlocksLeft': 'No free blocks left in the VPN range',
    'errors.vpn.noAddressesLeft': 'Network "{nombre}" has no free addresses for another member',
    'errors.vpn.vmNotYours': "These machines don't exist, don't belong to the network owner, or have no private address: {ids}",

    'errors.quotes.notFound': 'There is no quote {id}',
    'errors.quotes.unknownKind': 'Cannot quote "{kind}": the panel does not know that concept',
    'errors.quotes.badConfig': 'The configuration of item "{ref}" is not valid',
    'errors.quotes.vmNeedsPlanOrResources': 'Every machine needs a plan from the catalog, or all three resources (vCPU, memory and disk)',
    'errors.quotes.planNotFound': 'Plan {id} no longer exists in the catalog',
    'errors.quotes.customNeedsPermission': 'Quoting resources outside the catalog requires the plan management permission',
    'errors.quotes.hasProblems': 'The quote still has things to sort out, so it was not saved',
    'errors.quotes.duplicatedRef': 'Two items in the quote share the same reference',
    'errors.quotes.linkToNowhere': 'A link points to an item that is not in the quote',
    'errors.quotes.selfLink': 'An item cannot be linked to itself',

    'errors.support.notFound': 'There is no ticket {id}',
    'errors.support.onlyClose': 'On your own ticket you can only close it',
    'errors.support.staffOnly': 'Only the support team can change "{campo}"',
    'errors.support.vmNotYours': "That machine doesn't exist or isn't yours",
    'errors.support.attachmentNotFound': 'There is no such attachment',
    'errors.support.tooManyAttachments': 'You can attach up to {max} files per message',
    'errors.support.attachmentsTooHeavy': 'The attachments are too large together: try with fewer, or smaller ones',
    'errors.support.attachmentTooHeavy': 'Each file can be up to {max} MB',
    'errors.support.attachmentEmpty': 'The attachment is empty',
    'errors.support.tipoNoPermitido': 'Only {tipos} files can be attached',
    'errors.support.mimeMismatch': 'An attachment claims to be {declarado} but is actually {real}',

    'errors.mail.notConfigured': 'Outgoing email is not configured in the backend .env ({faltan}): without it the panel cannot send any email.',
    'errors.mail.invalidRecipient': 'The email address "{email}" is not valid',

    'quotes.pdf.title': 'Quote',
    'quotes.pdf.for': 'For',
    'quotes.pdf.period': 'Quoted period',
    'quotes.pdf.periodValue': '{count} {unit} ({hours} hours)',
    'quotes.pdf.concept': 'Item',
    'quotes.pdf.qty': 'Qty',
    'quotes.pdf.perHour': 'Per hour',
    'quotes.pdf.periodTotal': 'Total',
    'quotes.pdf.reaches': 'Reaches: {machines}',
    'quotes.pdf.hourlyTotal': 'Total per hour',
    'quotes.pdf.totalFor': 'Total for {count} {unit}',
    'quotes.pdf.requiredCredits': 'Credits to top up',
    'quotes.pdf.enoughBalance': 'Your current balance covers it',
    'quotes.pdf.balanceNote': 'Current balance: {balance}',
    'quotes.pdf.equivalences': 'The same basket, over other periods',
    'quotes.pdf.notes': 'Notes',
    'quotes.pdf.disclaimer': 'Prices are the ones in effect on {date} and were frozen into this document. Each resource rate is fixed when it is created and does not change afterwards. This quote does not reserve resources or guarantee availability.',
    'quotes.pdf.contact': 'Questions: {email}',
    'quotes.pdf.page': 'Page {n} of {total}',

    'common.period.minute_one': 'minute',
    'common.period.minute_other': 'minutes',
    'common.period.hour_one': 'hour',
    'common.period.hour_other': 'hours',
    'common.period.day_one': 'day',
    'common.period.day_other': 'days',
    'common.period.month_one': 'month',
    'common.period.month_other': 'months',
    'common.period.year_one': 'year',
    'common.period.year_other': 'years',

    'quotes.kind.vm': 'Virtual machine',
    'quotes.kind.vpnNetwork': 'VPN network',
    'quotes.title.vmPlan': '{plan} plan',
    'quotes.title.vmCustom': 'custom resources',
    'quotes.title.vpnNetwork': 'access VPN network',
    'quotes.specs.vm': '{vcpus} vCPU · {ram} GB RAM · {disk} GB disk · {network}',
    'quotes.specs.vpnNetwork': 'Up to 14 members · charged per network, not per member',
    'quotes.net.public': 'Dedicated public IP',
    'quotes.net.private': 'Private IP (shared NAT)',
    'quotes.line.plan': 'Compute for the {plan} plan',
    'quotes.line.compute': 'Compute (vCPU, memory and disk)',
    'quotes.line.publicIp': 'Dedicated public IP',
    'quotes.line.vpnNetwork': 'VPN network'
  }
}

module.exports = { MESSAGES }
