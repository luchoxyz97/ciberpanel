'use strict'

/**
 * Catalogo de plantillas de correo: la fuente unica de los textos por defecto y
 * de que variable puede usar cada una.
 *
 * Las plantillas se editan desde el panel y viven en `email_templates`, pero
 * ESTE archivo sigue siendo la referencia: lo usa el seed para sembrarlas, el
 * boton "restaurar" para volver al original, y `mailTemplates.cargar` como
 * respaldo si la fila no existe -- una notificacion que no sale porque falta una
 * fila de configuracion es exactamente el fallo silencioso que hay que evitar.
 *
 * `vars` es la LISTA BLANCA de cada plantilla. Guardar una plantilla que use algo
 * fuera de su lista es un 400 con las validas en el mensaje. Las globales van
 * aparte porque estan disponibles en todas.
 *
 * Sobre el HTML: estilos EN LINEA y tablas cuando hace falta. Los clientes de
 * correo ignoran `<style>` (Gmail lo descarta en el modo conversacion) y no
 * soportan flexbox ni grid. Se ve pobre en el editor y bien en el buzon, que es
 * donde importa.
 */

const LOCALES = ['es', 'en']

/** Disponibles en todas las plantillas; las resuelve `mailTemplates.render`. */
const VARIABLES_GLOBALES = ['panel_name', 'support_email', 'panel_url', 'year']

const BOTON = (url, texto) => `
      <table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0">
        <tr><td style="background:#1A73E8;border-radius:6px">
          <a href="${url}" style="display:inline-block;padding:12px 28px;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px">${texto}</a>
        </td></tr>
      </table>`

const P = 'margin:0 0 16px;font-size:15px;line-height:1.6;color:#202124'
const CHICO = 'margin:0 0 16px;font-size:13px;line-height:1.6;color:#5F6368'
const DATO = 'padding:6px 12px 6px 0;font-size:14px;color:#5F6368;vertical-align:top'
const VALOR = 'padding:6px 0;font-size:14px;color:#202124;font-weight:600'

const PLANTILLAS = {
  // --- Envoltorio ----------------------------------------------------------
  'layout.base': {
    descripcion: 'Marco común de todos los correos: encabezado, pie y estilos.',
    vars: ['content'],
    defaults: {
      es: {
        subject: '{{panel_name}}',
        body_html: `<div style="background:#F8F9FA;padding:24px 0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #DADCE0;border-radius:8px;overflow:hidden">
    <div style="padding:20px 32px;border-bottom:1px solid #DADCE0">
      <span style="font-size:17px;font-weight:600;color:#1A73E8">{{panel_name}}</span>
    </div>
    <div style="padding:32px">{{content}}</div>
    <div style="padding:16px 32px;border-top:1px solid #DADCE0;background:#F8F9FA">
      <p style="margin:0;font-size:12px;line-height:1.6;color:#5F6368">
        Este correo se envió automáticamente, no hace falta responderlo.
        Si necesitás ayuda, escribinos a {{support_email}}.
      </p>
    </div>
  </div>
  <p style="max-width:560px;margin:12px auto 0;font-size:11px;color:#5F6368;text-align:center">
    © {{year}} {{panel_name}}
  </p>
</div>`
      },
      en: {
        subject: '{{panel_name}}',
        body_html: `<div style="background:#F8F9FA;padding:24px 0;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #DADCE0;border-radius:8px;overflow:hidden">
    <div style="padding:20px 32px;border-bottom:1px solid #DADCE0">
      <span style="font-size:17px;font-weight:600;color:#1A73E8">{{panel_name}}</span>
    </div>
    <div style="padding:32px">{{content}}</div>
    <div style="padding:16px 32px;border-top:1px solid #DADCE0;background:#F8F9FA">
      <p style="margin:0;font-size:12px;line-height:1.6;color:#5F6368">
        This is an automated message, no need to reply.
        If you need help, write to us at {{support_email}}.
      </p>
    </div>
  </div>
  <p style="max-width:560px;margin:12px auto 0;font-size:11px;color:#5F6368;text-align:center">
    © {{year}} {{panel_name}}
  </p>
</div>`
      }
    }
  },

  // --- Registro y contraseñas ---------------------------------------------
  'register.verify': {
    descripcion: 'Se envía al registrarse, con el enlace que verifica el correo.',
    vars: ['full_name', 'verify_url', 'expires_hours'],
    defaults: {
      es: {
        subject: 'Confirmá tu correo en {{panel_name}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Creaste una cuenta en <b>{{panel_name}}</b>. Para activarla, confirmá que este correo es tuyo.</p>
${BOTON('{{verify_url}}', 'Confirmar mi correo')}
<p style="${CHICO}">El enlace vence en {{expires_hours}} horas. Si no funciona, copiá esta dirección en el navegador:<br>{{verify_url}}</p>
<p style="${CHICO}">Si no fuiste vos, ignorá este mensaje: la cuenta no se activa sola.</p>`
      },
      en: {
        subject: 'Confirm your email at {{panel_name}}',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">You created an account at <b>{{panel_name}}</b>. To activate it, confirm this email is yours.</p>
${BOTON('{{verify_url}}', 'Confirm my email')}
<p style="${CHICO}">The link expires in {{expires_hours}} hours. If the button does not work, paste this address in your browser:<br>{{verify_url}}</p>
<p style="${CHICO}">If this wasn't you, ignore this message: the account will not activate on its own.</p>`
      }
    }
  },

  'register.exists': {
    descripcion: 'Alguien intentó registrarse con un correo que ya tiene cuenta.',
    vars: ['full_name', 'login_url', 'forgot_url'],
    defaults: {
      es: {
        subject: 'Alguien intentó registrarse con tu correo en {{panel_name}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Alguien intentó crear una cuenta en <b>{{panel_name}}</b> con esta dirección, que ya tiene una cuenta. No hicimos ningún cambio.</p>
<p style="${P}">Si fuiste vos, entrá con tu cuenta de siempre: <a href="{{login_url}}">{{login_url}}</a></p>
<p style="${CHICO}">¿Olvidaste la contraseña? Recuperala en <a href="{{forgot_url}}">{{forgot_url}}</a>. Si no fuiste vos, no hace falta que hagas nada.</p>`
      },
      en: {
        subject: 'Someone tried to sign up with your email at {{panel_name}}',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Someone tried to create an account at <b>{{panel_name}}</b> with this address, which already has one. Nothing was changed.</p>
<p style="${P}">If it was you, sign in with your existing account: <a href="{{login_url}}">{{login_url}}</a></p>
<p style="${CHICO}">Forgot your password? Reset it at <a href="{{forgot_url}}">{{forgot_url}}</a>. If this wasn't you, no action is needed.</p>`
      }
    }
  },

  'password.reset': {
    descripcion: 'Enlace para elegir una contraseña nueva.',
    vars: ['full_name', 'reset_url', 'expires_minutes'],
    defaults: {
      es: {
        subject: 'Recuperá tu contraseña de {{panel_name}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Pediste cambiar la contraseña de tu cuenta en <b>{{panel_name}}</b>.</p>
${BOTON('{{reset_url}}', 'Elegir una contraseña nueva')}
<p style="${CHICO}">El enlace vence en {{expires_minutes}} minutos y se puede usar una sola vez. Si no funciona, copiá esta dirección:<br>{{reset_url}}</p>
<p style="${CHICO}">Si no lo pediste, ignorá este mensaje: tu contraseña sigue siendo la misma.</p>`
      },
      en: {
        subject: 'Reset your {{panel_name}} password',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">You asked to change the password for your <b>{{panel_name}}</b> account.</p>
${BOTON('{{reset_url}}', 'Choose a new password')}
<p style="${CHICO}">The link expires in {{expires_minutes}} minutes and can be used only once. If the button does not work, paste this address:<br>{{reset_url}}</p>
<p style="${CHICO}">If you didn't request this, ignore this message: your password has not changed.</p>`
      }
    }
  },

  'password.changed': {
    descripcion: 'Aviso de seguridad después de cambiar la contraseña.',
    vars: ['full_name', 'support_url'],
    defaults: {
      es: {
        subject: 'Tu contraseña de {{panel_name}} cambió',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">La contraseña de tu cuenta en <b>{{panel_name}}</b> acaba de cambiar, y se cerraron todas las sesiones abiertas en otros dispositivos.</p>
<p style="${CHICO}"><b>Si no fuiste vos</b>, escribinos ya mismo a {{support_email}}: alguien más tiene acceso a tu correo o a tu cuenta.</p>`
      },
      en: {
        subject: 'Your {{panel_name}} password was changed',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">The password for your <b>{{panel_name}}</b> account has just been changed, and all sessions on other devices were closed.</p>
<p style="${CHICO}"><b>If this wasn't you</b>, write to us right away at {{support_email}}: someone else has access to your email or your account.</p>`
      }
    }
  },

  // --- Ciclo de vida de las VMs -------------------------------------------
  //
  // El alta tiene DOS plantillas, no una con condicionales, porque el acceso a
  // una VM cambia por completo segun tenga IP publica o no, y el motor de estas
  // plantillas es `{{variable}}` a secas -- no tiene `if`, y meterle uno seria
  // inventar un lenguaje para un solo caso. Con dos plantillas, ademas, el
  // operador puede editar cada texto por separado desde Ajustes.
  //
  // SOBRE LA CONTRASENA EN EL CUERPO. Hasta el 2026-08-09 estas plantillas no la
  // llevaban, a proposito. Se cambio por decision del operador: el usuario la
  // necesita a mano y perderla obligaba a entrar por la consola a cambiarla desde
  // adentro. El costo asumido es real y no tiene vuelta: **queda en el buzon del
  // destinatario para siempre**. Lo que si se acota es la ventana del lado del
  // panel -- `sensible: true` hace que `mailQueue` borre las variables apenas la
  // fila deja de estar pendiente, en vez de conservarlas siete dias hasta la
  // poda.
  'vm.created.public': {
    descripcion: 'La VM terminó de crearse y tiene IP pública (acceso desde internet y desde la red interna).',
    sensible: true,
    vars: [
      'full_name', 'vm_name', 'vm_user', 'vm_password', 'vm_url',
      'vm_public_ip', 'vm_public_port', 'vm_private_ip', 'vm_private_port'
    ],
    defaults: {
      es: {
        subject: 'Tu máquina "{{vm_name}}" ya está lista',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Tu máquina virtual <b>{{vm_name}}</b> terminó de crearse y ya podés usarla. Como pediste <b>IP pública</b>, tenés habilitadas <b>las dos formas de entrar</b>.</p>

<p style="${P}"><b>1. Desde internet</b>, con la IP pública:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Dirección</td><td style="${VALOR}">{{vm_public_ip}}</td></tr>
  <tr><td style="${DATO}">Puerto</td><td style="${VALOR}">{{vm_public_port}}</td></tr>
</table>
<p style="${CHICO}">El puerto no es el estándar: se sortea uno alto por seguridad, así que hay que indicarlo al conectarse.</p>

<p style="${P}"><b>2. Desde tu red interna</b>, con la IP privada — tus otras máquinas y las redes VPN que la autoricen:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Dirección</td><td style="${VALOR}">{{vm_private_ip}}</td></tr>
  <tr><td style="${DATO}">Puerto</td><td style="${VALOR}">{{vm_private_port}}</td></tr>
</table>

<p style="${P}">Y estas son las credenciales, iguales para los dos accesos:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Usuario</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Contraseña</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>
<p style="${CHICO}"><b>Cambiala apenas entres.</b> Viajó por correo y va a quedar en tu buzón: cualquiera que lea este mensaje puede entrar a tu máquina.</p>
<p style="${CHICO}">Si la contraseña no te funciona, entrá por la <b>consola del panel</b> y cambiala desde adentro: la consola anda aunque la VM no tenga red, y el panel te avisa ahí si no pudo aplicarla.</p>
${BOTON('{{vm_url}}', 'Ver la máquina en el panel')}`
      },
      en: {
        subject: 'Your machine "{{vm_name}}" is ready',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Your virtual machine <b>{{vm_name}}</b> has finished provisioning and is ready to use. Since you asked for a <b>public IP</b>, <b>both ways in</b> are enabled.</p>

<p style="${P}"><b>1. From the internet</b>, using the public IP:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Address</td><td style="${VALOR}">{{vm_public_ip}}</td></tr>
  <tr><td style="${DATO}">Port</td><td style="${VALOR}">{{vm_public_port}}</td></tr>
</table>
<p style="${CHICO}">The port is not the standard one: a high port is drawn at random for safety, so you have to specify it when connecting.</p>

<p style="${P}"><b>2. From your internal network</b>, using the private IP — your other machines and the VPN networks allowed to reach it:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Address</td><td style="${VALOR}">{{vm_private_ip}}</td></tr>
  <tr><td style="${DATO}">Port</td><td style="${VALOR}">{{vm_private_port}}</td></tr>
</table>

<p style="${P}">These are the credentials, the same for both ways in:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">User</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Password</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>
<p style="${CHICO}"><b>Change it as soon as you get in.</b> It travelled by email and will stay in your mailbox: anyone who reads this message can get into your machine.</p>
<p style="${CHICO}">If the password doesn't work, get in through the <b>panel console</b> and change it from there: the console works even when the VM has no network, and the panel tells you there if it couldn't apply it.</p>
${BOTON('{{vm_url}}', 'Open the machine in the panel')}`
      }
    }
  },

  /**
   * El alta en un panel que corre sobre una red PRIVADA (modo laboratorio).
   *
   * Es una tercera plantilla y no un parche de las otras dos porque el motor no
   * tiene condicionales y las dos afirman cosas que ahi son falsas: la publica
   * promete "desde internet", y la privada asegura que la maquina "no es
   * alcanzable desde internet" y ofrece agregarle una IP publica que ese panel
   * no tiene para dar. Las dos mandarian al usuario a hacer algo que no existe.
   *
   * Lo que cambia de fondo es de quien depende llegar desde afuera: ahi ya no
   * es del panel sino del router de la casa, y el correo lo dice en vez de
   * prometerlo.
   */
  'vm.created.homelab': {
    descripcion: 'La VM terminó de crearse en un panel sobre red privada (modo laboratorio): se llega por la dirección del servidor dentro de la red.',
    sensible: true,
    vars: [
      'full_name', 'vm_name', 'vm_user', 'vm_password', 'vm_url',
      'vm_host_ip', 'vm_host_port', 'vm_private_ip', 'vm_private_port'
    ],
    defaults: {
      es: {
        subject: 'Tu máquina "{{vm_name}}" ya está lista',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Tu máquina virtual <b>{{vm_name}}</b> terminó de crearse y ya podés usarla. Este panel funciona sobre una <b>red privada</b>, así que se entra <b>desde la red</b>, no desde internet.</p>

<p style="${P}"><b>1. Desde cualquier equipo de la red</b>, con la dirección del servidor:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Dirección</td><td style="${VALOR}">{{vm_host_ip}}</td></tr>
  <tr><td style="${DATO}">Puerto</td><td style="${VALOR}">{{vm_host_port}}</td></tr>
</table>
<p style="${CHICO}">La dirección es la del servidor y es la misma para todas las máquinas: lo que cambia es el puerto, y por eso hay que indicarlo al conectarse.</p>

<p style="${P}"><b>2. Desde tus otras máquinas y por VPN</b>, con la dirección propia de esta máquina:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Dirección</td><td style="${VALOR}">{{vm_private_ip}}</td></tr>
  <tr><td style="${DATO}">Puerto</td><td style="${VALOR}">{{vm_private_port}}</td></tr>
</table>

<p style="${P}">Y estas son las credenciales, iguales para los dos accesos:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Usuario</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Contraseña</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>
<p style="${CHICO}"><b>Cambiala apenas entres.</b> Viajó por correo y va a quedar en tu buzón: cualquiera que lea este mensaje puede entrar a tu máquina.</p>
<p style="${CHICO}">Si la contraseña no te funciona, entrá por la <b>consola del panel</b> y cambiala desde adentro: la consola anda aunque la VM no tenga red, y el panel te avisa ahí si no pudo aplicarla.</p>
${BOTON('{{vm_url}}', 'Ver la máquina en el panel')}`
      },
      en: {
        subject: 'Your machine "{{vm_name}}" is ready',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Your virtual machine <b>{{vm_name}}</b> has finished provisioning and is ready to use. This panel runs on a <b>private network</b>, so you get in <b>from the network</b>, not from the internet.</p>

<p style="${P}"><b>1. From any machine on the network</b>, using the server address:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Address</td><td style="${VALOR}">{{vm_host_ip}}</td></tr>
  <tr><td style="${DATO}">Port</td><td style="${VALOR}">{{vm_host_port}}</td></tr>
</table>
<p style="${CHICO}">The address is the server's and it is the same for every machine: what changes is the port, so you have to specify it when connecting.</p>

<p style="${P}"><b>2. From your other machines and over VPN</b>, using this machine's own address:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Address</td><td style="${VALOR}">{{vm_private_ip}}</td></tr>
  <tr><td style="${DATO}">Port</td><td style="${VALOR}">{{vm_private_port}}</td></tr>
</table>

<p style="${P}">These are the credentials, the same for both ways in:</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">User</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Password</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>
<p style="${CHICO}"><b>Change it as soon as you get in.</b> It travelled by email and will stay in your mailbox: anyone who reads this message can get into your machine.</p>
<p style="${CHICO}">If the password doesn't work, get in through the <b>panel console</b> and change it from there: the console works even when the VM has no network, and the panel tells you there if it couldn't apply it.</p>
${BOTON('{{vm_url}}', 'Open the machine in the panel')}`
      }
    }
  },

  'auth.magicLink': {
    descripcion: 'El enlace para entrar sin contraseña. Es la ÚNICA forma de entrar al ciber.',
    sensible: true,
    vars: ['full_name', 'url', 'minutos'],
    defaults: {
      es: {
        subject: 'Tu enlace para entrar',
        body_html: `<p style="${P}">Hola:</p>
<p style="${P}">Tocá el botón y entrás. No hace falta contraseña.</p>
${BOTON('{{url}}', 'Entrar')}
<p style="${P}">El enlace sirve <b>una sola vez</b> y vence en <b>{{minutos}} minutos</b>. Si se te venció, pedí otro desde la misma pantalla.</p>
<p style="${P}">Si no pediste esto, no hagas nada: sin tocar el botón no pasa nada.</p>`
      },
      en: {
        subject: 'Your sign-in link',
        body_html: `<p style="${P}">Hi:</p>
<p style="${P}">Tap the button to sign in. No password needed.</p>
${BOTON('{{url}}', 'Sign in')}
<p style="${P}">The link works <b>once</b> and expires in <b>{{minutos}} minutes</b>. If it expired, request a new one from the same screen.</p>
<p style="${P}">If you did not request this, ignore it: nothing happens unless you tap the button.</p>`
      }
    }
  },

  'vm.created.private': {
    descripcion: 'La VM terminó de crearse y NO tiene IP pública (sólo acceso por la IP privada).',
    sensible: true,
    vars: ['full_name', 'vm_name', 'vm_user', 'vm_password', 'vm_url', 'vm_private_ip', 'vm_private_port'],
    defaults: {
      es: {
        subject: 'Tu máquina "{{vm_name}}" ya está lista',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Tu máquina virtual <b>{{vm_name}}</b> terminó de crearse y ya podés usarla. Como la creaste <b>sin IP pública</b>, está habilitado <b>únicamente el acceso por la IP privada</b>: no es alcanzable desde internet.</p>

<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Dirección</td><td style="${VALOR}">{{vm_private_ip}}</td></tr>
  <tr><td style="${DATO}">Puerto</td><td style="${VALOR}">{{vm_private_port}}</td></tr>
  <tr><td style="${DATO}">Usuario</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Contraseña</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>

<p style="${P}">Podés entrar desde <b>tus otras máquinas</b>, desde las <b>redes VPN</b> que la autoricen, y siempre desde la <b>consola del panel</b>, que funciona aunque la VM todavía no tenga red.</p>
<p style="${CHICO}">Si más adelante querés llegar desde internet, podés agregarle una IP pública desde el panel: el acceso por la privada sigue funcionando igual.</p>
<p style="${CHICO}"><b>Cambiá la contraseña apenas entres.</b> Viajó por correo y va a quedar en tu buzón.</p>
<p style="${CHICO}">Si la contraseña no te funciona, entrá por la <b>consola del panel</b> y cambiala desde adentro: la consola anda aunque la VM no tenga red, y el panel te avisa ahí si no pudo aplicarla.</p>
${BOTON('{{vm_url}}', 'Ver la máquina en el panel')}`
      },
      en: {
        subject: 'Your machine "{{vm_name}}" is ready',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Your virtual machine <b>{{vm_name}}</b> has finished provisioning and is ready to use. Since you created it <b>without a public IP</b>, <b>only the private-IP access</b> is enabled: it cannot be reached from the internet.</p>

<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Address</td><td style="${VALOR}">{{vm_private_ip}}</td></tr>
  <tr><td style="${DATO}">Port</td><td style="${VALOR}">{{vm_private_port}}</td></tr>
  <tr><td style="${DATO}">User</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Password</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>

<p style="${P}">You can get in from <b>your other machines</b>, from the <b>VPN networks</b> allowed to reach it, and always from the <b>panel console</b>, which works even when the VM has no network yet.</p>
<p style="${CHICO}">If you later want to reach it from the internet, you can add a public IP from the panel: the private-IP access keeps working the same.</p>
<p style="${CHICO}"><b>Change the password as soon as you get in.</b> It travelled by email and will stay in your mailbox.</p>
<p style="${CHICO}">If the password doesn't work, get in through the <b>panel console</b> and change it from there: the panel tells you there if it couldn't apply it.</p>
${BOTON('{{vm_url}}', 'Open the machine in the panel')}`
      }
    }
  },

  'vm.password.reset': {
    descripcion: 'Se restableció la contraseña de acceso de la VM.',
    sensible: true,
    vars: ['full_name', 'vm_name', 'vm_user', 'vm_password', 'vm_url', 'applied_note'],
    defaults: {
      es: {
        subject: 'Contraseña nueva para tu máquina "{{vm_name}}"',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Se restableció la contraseña de acceso de tu máquina virtual <b>{{vm_name}}</b>. {{applied_note}}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Usuario</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Contraseña</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>
<p style="${CHICO}"><b>Cambiala apenas entres.</b> Viajó por correo y va a quedar en tu buzón.</p>
<p style="${CHICO}"><b>Si no pediste este cambio</b>, escribinos ya mismo a {{support_email}}: alguien más tiene acceso a tu cuenta del panel.</p>
${BOTON('{{vm_url}}', 'Ver la máquina en el panel')}`
      },
      en: {
        subject: 'New password for your machine "{{vm_name}}"',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">The access password for your virtual machine <b>{{vm_name}}</b> was reset. {{applied_note}}</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">User</td><td style="${VALOR}">{{vm_user}}</td></tr>
  <tr><td style="${DATO}">Password</td><td style="${VALOR}">{{vm_password}}</td></tr>
</table>
<p style="${CHICO}"><b>Change it as soon as you get in.</b> It travelled by email and will stay in your mailbox.</p>
<p style="${CHICO}"><b>If you didn't ask for this</b>, write to us right away at {{support_email}}: someone else has access to your panel account.</p>
${BOTON('{{vm_url}}', 'Open the machine in the panel')}`
      }
    }
  },

  'vm.deleted': {
    descripcion: 'La VM se eliminó definitivamente.',
    vars: ['full_name', 'vm_name'],
    defaults: {
      es: {
        subject: 'Se eliminó tu máquina "{{vm_name}}"',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">La máquina virtual <b>{{vm_name}}</b> se eliminó del panel, junto con su disco. <b>Esta acción no se puede deshacer</b> y dejó de generar consumo.</p>
<p style="${CHICO}">Si no pediste la baja, escribinos a {{support_email}}.</p>`
      },
      en: {
        subject: 'Your machine "{{vm_name}}" was deleted',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">The virtual machine <b>{{vm_name}}</b> was deleted from the panel along with its disk. <b>This cannot be undone</b> and it stopped accruing charges.</p>
<p style="${CHICO}">If you did not request this, write to us at {{support_email}}.</p>`
      }
    }
  },

  'service.suspended': {
    descripcion: 'Suspensión automática por quedarse sin créditos.',
    vars: ['full_name', 'resources', 'balance', 'currency', 'billing_url'],
    defaults: {
      es: {
        subject: 'Suspendimos tu servicio por falta de créditos',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Tu saldo llegó a <b>{{balance}} {{currency}}</b> y suspendimos lo que estaba consumiendo:</p>
<p style="${P}">{{resources}}</p>
<p style="${P}"><b>No se borró nada.</b> Los discos y las configuraciones están intactos, y todo vuelve a funcionar apenas cargues saldo. Mientras esté suspendido no se cobra.</p>
${BOTON('{{billing_url}}', 'Cargar saldo')}`
      },
      en: {
        subject: 'Your service was suspended for lack of credits',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Your balance reached <b>{{balance}} {{currency}}</b> and we suspended what was accruing charges:</p>
<p style="${P}">{{resources}}</p>
<p style="${P}"><b>Nothing was deleted.</b> Disks and settings are intact, and everything comes back as soon as you top up. While suspended, nothing is charged.</p>
${BOTON('{{billing_url}}', 'Add credits')}`
      }
    }
  },

  /**
   * La hermana de `service.suspended` para cuando lo suspendido incluye una VM de
   * prueba con fecha de borrado.
   *
   * Existe por una sola razon, y es que la otra dice literalmente "No se borro
   * nada". Para una VM de prueba eso deja de ser cierto, y mandarle esa promesa a
   * quien esta por perder su maquina seria la peor forma posible de estrenar el
   * borrado automatico.
   *
   * El orden de las frases: primero QUE pasa y CUANDO --con fecha, no "pronto"--,
   * despues como evitarlo, y recien al final que lo suspendido no cobra. La fecha
   * va temprano porque es el unico dato con el que la persona puede tomar una
   * decision.
   */
  'service.suspendedTrial': {
    descripcion: 'Suspensión por falta de créditos, con aviso de borrado de las máquinas de prueba.',
    vars: ['full_name', 'resources', 'balance', 'currency', 'billing_url', 'delete_at'],
    defaults: {
      es: {
        subject: 'Tu prueba quedó suspendida: se borra el {{delete_at}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Tu saldo llegó a <b>{{balance}} {{currency}}</b> y suspendimos lo que estaba consumiendo:</p>
<p style="${P}">{{resources}}</p>
<p style="${P}">Como es una cuenta de prueba, <b>lo que quedó suspendido se elimina el {{delete_at}}</b>, con su disco y sin vuelta atrás.</p>
<p style="${P}">Para conservarlo alcanza con cargar saldo antes de esa fecha: la máquina vuelve a andar tal como la dejaste y deja de tener fecha de borrado. Con la primera recarga tu cuenta además deja de ser de prueba.</p>
${BOTON('{{billing_url}}', 'Cargar saldo y conservarla')}
<p style="${CHICO}">Mientras está suspendida no se te cobra nada.</p>`
      },
      en: {
        subject: 'Your trial was suspended: it will be deleted on {{delete_at}}',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Your balance reached <b>{{balance}} {{currency}}</b> and we suspended what was accruing charges:</p>
<p style="${P}">{{resources}}</p>
<p style="${P}">Because this is a trial account, <b>what was suspended will be deleted on {{delete_at}}</b>, along with its disk and with no way back.</p>
<p style="${P}">To keep it, just add credits before that date: the machine comes back exactly as you left it and loses its deletion date. With your first top-up the account also stops being a trial.</p>
${BOTON('{{billing_url}}', 'Add credits and keep it')}
<p style="${CHICO}">While suspended, nothing is charged.</p>`
      }
    }
  },

  /**
   * El aviso posterior al borrado automatico.
   *
   * No se reusa `vm.deleted` porque termina en "si no pediste la baja,
   * escribinos", y aca nadie la pidio: la pidio el sistema. Ese texto convertiria
   * un final anunciado en la sospecha de que algo salio mal.
   */
  'vm.trialDeleted': {
    descripcion: 'Se borró una máquina de prueba por vencerse el plazo tras la suspensión.',
    vars: ['full_name', 'vm_name'],
    defaults: {
      es: {
        subject: 'Se eliminó tu máquina de prueba "{{vm_name}}"',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Se cumplió el plazo que te habíamos avisado y la máquina de prueba <b>{{vm_name}}</b> se eliminó junto con su disco. <b>No se puede recuperar.</b></p>
<p style="${P}">Podés crear una nueva cuando quieras. Si cargás saldo, tu cuenta deja de ser de prueba y tus máquinas ya no tienen fecha de vencimiento.</p>
<p style="${CHICO}">Cualquier duda, escribinos a {{support_email}}.</p>`
      },
      en: {
        subject: 'Your trial machine "{{vm_name}}" was deleted',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">The deadline we told you about has passed and the trial machine <b>{{vm_name}}</b> was deleted along with its disk. <b>It cannot be recovered.</b></p>
<p style="${P}">You can create a new one whenever you want. If you add credits, your account stops being a trial and your machines no longer have an expiry date.</p>
<p style="${CHICO}">Any questions, write to us at {{support_email}}.</p>`
      }
    }
  },

  'account.suspended': {
    descripcion: 'Un administrador suspendió la cuenta.',
    vars: ['full_name', 'reason'],
    defaults: {
      es: {
        subject: 'Tu cuenta de {{panel_name}} quedó suspendida',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Un administrador suspendió tu cuenta en <b>{{panel_name}}</b>. Mientras dure, no vas a poder entrar al panel ni acceder a tus máquinas.</p>
<p style="${P}">Motivo: {{reason}}</p>
<p style="${CHICO}">Para revisar la situación, escribinos a {{support_email}}.</p>`
      },
      en: {
        subject: 'Your {{panel_name}} account was suspended',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">An administrator suspended your account at <b>{{panel_name}}</b>. While it lasts, you cannot sign in or reach your machines.</p>
<p style="${P}">Reason: {{reason}}</p>
<p style="${CHICO}">To review this, write to us at {{support_email}}.</p>`
      }
    }
  },

  'account.reactivated': {
    descripcion: 'Se levantó la suspensión de la cuenta.',
    vars: ['full_name', 'login_url'],
    defaults: {
      es: {
        subject: 'Tu cuenta de {{panel_name}} está activa otra vez',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Se levantó la suspensión de tu cuenta en <b>{{panel_name}}</b>. Ya podés entrar y usar tus máquinas con normalidad.</p>
${BOTON('{{login_url}}', 'Entrar al panel')}`
      },
      en: {
        subject: 'Your {{panel_name}} account is active again',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">The suspension on your <b>{{panel_name}}</b> account was lifted. You can sign in and use your machines as usual.</p>
${BOTON('{{login_url}}', 'Sign in')}`
      }
    }
  },

  'account.deleted': {
    descripcion: 'La cuenta se eliminó del panel.',
    vars: ['full_name'],
    defaults: {
      es: {
        subject: 'Se eliminó tu cuenta de {{panel_name}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Tu cuenta en <b>{{panel_name}}</b> se eliminó y ya no vas a poder entrar.</p>
<p style="${CHICO}">Si no pediste la baja, escribinos a {{support_email}}.</p>`
      },
      en: {
        subject: 'Your {{panel_name}} account was deleted',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">Your account at <b>{{panel_name}}</b> was deleted and you can no longer sign in.</p>
<p style="${CHICO}">If you did not request this, write to us at {{support_email}}.</p>`
      }
    }
  },

  // --- Soporte -------------------------------------------------------------
  'ticket.new': {
    descripcion: 'Aviso al soporte de que entró un ticket nuevo.',
    vars: ['ticket_id', 'ticket_subject', 'ticket_excerpt', 'ticket_url', 'user_email', 'priority', 'category'],
    defaults: {
      es: {
        subject: '[#{{ticket_id}}] {{ticket_subject}}',
        body_html: `<p style="${P}">Entró un ticket nuevo en <b>{{panel_name}}</b>.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">De</td><td style="${VALOR}">{{user_email}}</td></tr>
  <tr><td style="${DATO}">Categoría</td><td style="${VALOR}">{{category}}</td></tr>
  <tr><td style="${DATO}">Prioridad</td><td style="${VALOR}">{{priority}}</td></tr>
</table>
<p style="${P}">{{ticket_excerpt}}</p>
${BOTON('{{ticket_url}}', 'Abrir el ticket')}`
      },
      en: {
        subject: '[#{{ticket_id}}] {{ticket_subject}}',
        body_html: `<p style="${P}">A new ticket was opened at <b>{{panel_name}}</b>.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">From</td><td style="${VALOR}">{{user_email}}</td></tr>
  <tr><td style="${DATO}">Category</td><td style="${VALOR}">{{category}}</td></tr>
  <tr><td style="${DATO}">Priority</td><td style="${VALOR}">{{priority}}</td></tr>
</table>
<p style="${P}">{{ticket_excerpt}}</p>
${BOTON('{{ticket_url}}', 'Open the ticket')}`
      }
    }
  },

  'ticket.reply': {
    descripcion: 'Respuesta en un ticket.',
    vars: ['full_name', 'ticket_id', 'ticket_subject', 'ticket_excerpt', 'ticket_url', 'author'],
    defaults: {
      es: {
        subject: 'Re: [#{{ticket_id}}] {{ticket_subject}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">{{author}} respondió en tu ticket <b>#{{ticket_id}} — {{ticket_subject}}</b>:</p>
<div style="margin:0 0 16px;padding:12px 16px;background:#F8F9FA;border-left:3px solid #1A73E8;font-size:14px;line-height:1.6;color:#202124">{{ticket_excerpt}}</div>
${BOTON('{{ticket_url}}', 'Ver la conversación')}
<p style="${CHICO}">Respondé desde el panel, no por correo: así queda todo en el mismo hilo.</p>`
      },
      en: {
        subject: 'Re: [#{{ticket_id}}] {{ticket_subject}}',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">{{author}} replied to your ticket <b>#{{ticket_id}} — {{ticket_subject}}</b>:</p>
<div style="margin:0 0 16px;padding:12px 16px;background:#F8F9FA;border-left:3px solid #1A73E8;font-size:14px;line-height:1.6;color:#202124">{{ticket_excerpt}}</div>
${BOTON('{{ticket_url}}', 'View the conversation')}
<p style="${CHICO}">Reply from the panel rather than by email, so everything stays in one thread.</p>`
      }
    }
  },

  // --- Diagnóstico ---------------------------------------------------------
  'smtp.test': {
    descripcion: 'Correo de prueba del botón de diagnóstico de SMTP.',
    vars: ['full_name', 'host', 'port'],
    defaults: {
      es: {
        subject: 'Prueba de envío de {{panel_name}}',
        body_html: `<p style="${P}">Hola {{full_name}}:</p>
<p style="${P}">Si estás leyendo esto, el correo saliente de <b>{{panel_name}}</b> funciona.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Servidor</td><td style="${VALOR}">{{host}}</td></tr>
  <tr><td style="${DATO}">Puerto</td><td style="${VALOR}">{{port}}</td></tr>
</table>
<p style="${CHICO}">Lo pediste vos desde la pantalla de ajustes del panel.</p>`
      },
      en: {
        subject: '{{panel_name}} test message',
        body_html: `<p style="${P}">Hi {{full_name}},</p>
<p style="${P}">If you are reading this, outgoing email for <b>{{panel_name}}</b> works.</p>
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 16px">
  <tr><td style="${DATO}">Server</td><td style="${VALOR}">{{host}}</td></tr>
  <tr><td style="${DATO}">Port</td><td style="${VALOR}">{{port}}</td></tr>
</table>
<p style="${CHICO}">You triggered this from the panel settings screen.</p>`
      }
    }
  }
}

module.exports = { PLANTILLAS, VARIABLES_GLOBALES, LOCALES }
