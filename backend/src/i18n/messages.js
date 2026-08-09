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
    'errors.credits.insufficient': 'Saldo insuficiente: hacen falta al menos {necesario} {moneda} para una hora y hay {disponible} disponibles',
    'errors.credits.mustBePositive': 'Saldo insuficiente: hay {saldo} {moneda} y hace falta superar {limite} para volver a habilitar el servicio',

    // --- Maquinas virtuales ---
    'errors.vm.notFound': 'No existe la máquina {id}',
    'errors.vm.mustBeOff': 'La máquina tiene que estar apagada para esta operación',
    'errors.vm.suspended': 'La VM está suspendida administrativamente: no se puede encender',
    'errors.vm.nameTaken': 'Ya existe una máquina llamada "{nombre}"',
    'errors.vm.diskShrink': 'El disco no se puede achicar',
    'errors.vm.needsPlan': 'Hay que elegir un plan',

    // --- VPN ---
    'errors.vpn.needsKeySecret': 'Falta configurar VPN_KEY_SECRET en el backend: sin esa clave no se pueden guardar las credenciales de los integrantes.',
    'errors.vpn.needsPrivateVm': 'La VPN sirve para llegar a tus máquinas privadas y no tenés ninguna activa. Creá una máquina con red privada (o reanudá una suspendida) y volvé a intentar.',
    'errors.vpn.networkSuspended': 'La red "{nombre}" está suspendida ({motivo}): no se pueden agregar integrantes hasta que vuelva a habilitarse.',
    'errors.vpn.nameTaken': 'Ya tenés una red VPN llamada "{nombre}"',
    'errors.vpn.noBlocksLeft': 'No quedan bloques libres en el rango de la VPN',
    'errors.vpn.noAddressesLeft': 'La red "{nombre}" no tiene direcciones libres para otro integrante',
    'errors.vpn.vmNotYours': 'Estas máquinas no existen, no pertenecen al dueño de la red o no tienen red privada: {ids}',

    // --- Soporte ---
    'errors.support.notFound': 'No existe el ticket {id}',
    'errors.support.onlyClose': 'Sobre un ticket propio solo podés cerrarlo',
    'errors.support.staffOnly': 'Solo el equipo de soporte puede cambiar "{campo}"',
    'errors.support.vmNotYours': 'Esa máquina no existe o no es tuya',
    'errors.support.attachmentNotFound': 'No existe ese adjunto',
    'errors.support.tooManyAttachments': 'Se pueden adjuntar hasta {max} imágenes por mensaje',
    'errors.support.attachmentsTooHeavy': 'Los adjuntos juntos son demasiado grandes: probá con menos, o con imágenes más chicas',
    'errors.support.notAnImage': 'El adjunto no es una imagen PNG, JPEG ni WebP',
    'errors.support.mimeMismatch': 'Un adjunto dice ser {declarado} pero en realidad es {real}',

    // --- Correo ---
    'errors.mail.notConfigured': 'Falta configurar el correo saliente en el .env del backend ({faltan}): sin eso el panel no puede enviar ningún correo.',
    'errors.mail.invalidRecipient': 'La dirección de correo "{email}" no es válida'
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

    'errors.credits.insufficient': 'Not enough credits: at least {necesario} {moneda} are needed for one hour and {disponible} are available',
    'errors.credits.mustBePositive': 'Not enough credits: there are {saldo} {moneda} and the balance has to be above {limite} to re-enable the service',

    'errors.vm.notFound': 'There is no machine {id}',
    'errors.vm.mustBeOff': 'The machine has to be powered off for this operation',
    'errors.vm.suspended': 'This VM is administratively suspended: it cannot be started',
    'errors.vm.nameTaken': 'A machine named "{nombre}" already exists',
    'errors.vm.diskShrink': 'The disk cannot be shrunk',
    'errors.vm.needsPlan': 'You have to choose a plan',

    'errors.vpn.needsKeySecret': 'VPN_KEY_SECRET is not configured on the backend: without that key member credentials cannot be stored.',
    'errors.vpn.needsPrivateVm': "A VPN exists to reach your private machines and you don't have any active. Create a machine with a private address (or resume a suspended one) and try again.",
    'errors.vpn.networkSuspended': 'Network "{nombre}" is suspended ({motivo}): members cannot be added until it is enabled again.',
    'errors.vpn.nameTaken': 'You already have a VPN network named "{nombre}"',
    'errors.vpn.noBlocksLeft': 'No free blocks left in the VPN range',
    'errors.vpn.noAddressesLeft': 'Network "{nombre}" has no free addresses for another member',
    'errors.vpn.vmNotYours': "These machines don't exist, don't belong to the network owner, or have no private address: {ids}",

    'errors.support.notFound': 'There is no ticket {id}',
    'errors.support.onlyClose': 'On your own ticket you can only close it',
    'errors.support.staffOnly': 'Only the support team can change "{campo}"',
    'errors.support.vmNotYours': "That machine doesn't exist or isn't yours",
    'errors.support.attachmentNotFound': 'There is no such attachment',
    'errors.support.tooManyAttachments': 'You can attach up to {max} images per message',
    'errors.support.attachmentsTooHeavy': 'The attachments are too large together: try with fewer, or with smaller images',
    'errors.support.notAnImage': 'The attachment is not a PNG, JPEG or WebP image',
    'errors.support.mimeMismatch': 'An attachment claims to be {declarado} but is actually {real}',

    'errors.mail.notConfigured': 'Outgoing email is not configured in the backend .env ({faltan}): without it the panel cannot send any email.',
    'errors.mail.invalidRecipient': 'The email address "{email}" is not valid'
  }
}

module.exports = { MESSAGES }
