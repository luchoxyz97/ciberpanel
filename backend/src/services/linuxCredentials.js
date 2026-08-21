'use strict'

/**
 * Cambio de la contrasena de acceso de una VM Linux.
 *
 * Es el hermano que faltaba de `windowsCredentials.js`: `linuxNetwork.js` solo
 * cubria la red, asi que en Linux el panel no tenia ninguna forma de recuperar
 * una VM cuya contrasena se perdio -- y la contrasena inicial no se persiste, a
 * proposito, asi que "se perdio" es un caso normal, no un accidente.
 *
 * Dos caminos, y la diferencia entre ellos importa para el usuario:
 *
 *   - ONLINE (VM encendida, guest agent vivo): se aplica y se VERIFICA en el
 *     momento, sin reiniciar nada.
 *   - OFFLINE (VM apagada): el host reescribe `/etc/shadow` dentro del qcow2 con
 *     libguestfs. Tambien se verifica en el acto, leyendo de vuelta el hash.
 *     Este camino es el que cubre "el agente esta muerto" o "el sistema no
 *     arranca", que es justo cuando mas falta hace.
 *
 * ---------------------------------------------------------------------------
 * La contrasena NO puede viajar en el argv del huesped
 * ---------------------------------------------------------------------------
 *
 * `guestExec` corre un proceso adentro de la VM, y sus argumentos quedan a la
 * vista de cualquier usuario sin privilegios del huesped en /proc/*<pid>*&#47;cmdline
 * mientras dura. En un panel que le vende VMs a terceros, mandar ahi la clave de
 * root seria entregarsela a los propios usuarios de esa maquina.
 *
 * Por eso van dos medidas juntas: se manda el HASH y no la contrasena
 * (`chpasswd -e`), y se lo manda por STDIN (`inputData` de `guestExec`, que usa
 * el `input-data` de qemu-ga). Ni el hash aparece en ningun argv.
 */

const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const guestAgent = require('./guestAgent')
const cloudInit = require('./cloudInit')

/**
 * Script del camino online.
 *
 * Hace tres cosas, y las tres hacen falta:
 *
 *   1. `chpasswd -e` con el hash que llega por stdin.
 *   2. `passwd -u`, porque una VM creada CON clave SSH tiene el campo de
 *      /etc/shadow en `!` o `*` -- la cuenta esta bloqueada para contrasena--
 *      y ponerle un hash sin desbloquearla no alcanza.
 *   3. Habilitar `PasswordAuthentication` en sshd. Sin esto, en una VM creada
 *      con clave SSH la contrasena queda perfecta y el login por SSH la rechaza
 *      igual: las imagenes cloud de Ubuntu traen
 *      `/etc/ssh/sshd_config.d/60-cloudimg-settings.conf` con
 *      `PasswordAuthentication no`, y `buildUserData` emite `ssh_pwauth: false`
 *      cuando hay clave. Entregar una contrasena que no sirve para entrar es
 *      peor que no entregar nada, asi que se habilita -- y se INFORMA, porque es
 *      un cambio en la postura de seguridad de la maquina del cliente.
 */
function buildCredentialScript ({ user }) {
  return `
set -u
U='${user}'
cat | chpasswd -e || exit 10
passwd -u "$U" >/dev/null 2>&1 || true

mkdir -p /etc/ssh/sshd_config.d
printf 'PasswordAuthentication yes\\nKbdInteractiveAuthentication yes\\n' > /etc/ssh/sshd_config.d/99-cibercp-password-auth.conf
systemctl reload sshd 2>/dev/null || systemctl reload ssh 2>/dev/null || true

# Verificacion: el campo 2 de /etc/shadow tiene que ser un hash SHA-512 y no
# un '!' ni un '*'. Se comprueba el FORMATO, no el valor: comparar el hash
# obligaria a mandarlo dos veces.
awk -F: -v u="$U" '$1==u {print ($2 ~ /^\\$6\\$/) ? "CIBERCP OK" : "CIBERCP FALLO"}' /etc/shadow
`.trim()
}

/**
 * Aplica la contrasena con la VM encendida, por el guest agent.
 *
 * @returns {Promise<{status:'aplicada'|'sin-agente'|'fallo', detail?:string, notes?:string}>}
 */
async function ensureCredentialsOnline (domain, { user, password }, { timeoutMs = 45_000 } = {}) {
  const vence = Date.now() + timeoutMs
  const { agentMs } = guestAgent.splitBudget(timeoutMs)

  const ready = await guestAgent.waitUntilReady(domain, { timeoutMs: agentMs })
  if (!ready) return { status: 'sin-agente', detail: 'el qemu-guest-agent no respondio a tiempo' }

  const hash = await cloudInit.hashPassword(password)
  const result = await guestAgent.guestExec(
    domain,
    '/bin/sh',
    ['-c', buildCredentialScript({ user })],
    { timeoutMs: vence - Date.now(), inputData: `${user}:${hash}\n` }
  )

  if (!result) return { status: 'fallo', detail: 'el script no termino dentro del plazo' }
  if (result.gone) return { status: 'fallo', detail: 'la VM dejo de responder mientras se aplicaba' }

  const out = (result.out || '').trim()
  if (out.includes('CIBERCP OK')) {
    return { status: 'aplicada', notes: 'Se habilito el login por contrasena en SSH.' }
  }
  return { status: 'fallo', detail: out || result.err || 'no se pudo fijar la contrasena en el huesped' }
}

/** Corre `guestfish` con los comandos por stdin. Ver `windowsFirstBoot.guestfish`. */
function guestfish (args, entrada, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    const hijo = spawn('guestfish', args, {
      env: { ...process.env, LIBGUESTFS_BACKEND: 'direct' },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let salida = ''
    let error = ''
    hijo.stdout.on('data', (d) => { salida += d })
    hijo.stderr.on('data', (d) => { error += d })
    const plazo = setTimeout(() => {
      hijo.kill('SIGKILL')
      reject(new Error(`guestfish no termino en ${Math.round(timeoutMs / 1000)} s`))
    }, timeoutMs)
    hijo.on('error', (err) => { clearTimeout(plazo); reject(err) })
    hijo.on('close', (code) => {
      clearTimeout(plazo)
      if (code === 0) return resolve({ salida, error })
      reject(new Error(error.trim() || salida.trim() || `guestfish salio con codigo ${code}`))
    })
    hijo.stdin.end(entrada)
  })
}

/**
 * Reescribe el campo de contrasena de `/etc/shadow` con la VM APAGADA.
 *
 * Se baja el archivo, se edita en el host y se sube con `upload`, que TRUNCA el
 * archivo existente en vez de recrearlo: asi conserva inode, modo, uid/gid y
 * -- lo que importa de verdad-- los xattrs de SELinux. En AlmaLinux
 * `/etc/shadow` lleva la etiqueta `shadow_t`, y perderla deja al sistema sin
 * poder autenticar a nadie, que es un desastre bastante peor que la contrasena
 * olvidada que se venia a arreglar.
 *
 * No se usa `virt-customize --password`: pone el selector en el argv del proceso
 * DEL HOST, y ademas genera su propia sal, con lo cual despues no se puede
 * verificar leyendo el hash de vuelta -- solo se podria comprobar que "hay algun
 * hash", que no es lo mismo.
 *
 * @returns {Promise<{status:'aplicada'|'fallo', detail?:string, notes?:string}>}
 */
async function ensureCredentialsOffline (diskPath, { user, password }, { timeoutMs = 60_000 } = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibercp-shadow-'))
  await fs.chmod(tmpDir, 0o700)
  const local = path.join(tmpDir, 'shadow')

  try {
    const hash = await cloudInit.hashPassword(password)

    await guestfish(['--rw', '--format=qcow2', '-a', diskPath, '-i'],
      `download /etc/shadow ${local}\n`, { timeoutMs })

    const original = await fs.readFile(local, 'utf8')
    const lineas = original.split('\n')
    // Dias desde epoch: es el campo 3 de /etc/shadow ("ultimo cambio"). Sin
    // actualizarlo, una politica de expiracion podria dar la contrasena nueva
    // por vencida el mismo dia en que se puso.
    const hoy = Math.floor(Date.now() / 86400000)

    let encontrado = false
    const nuevas = lineas.map((linea) => {
      const campos = linea.split(':')
      if (campos[0] !== user) return linea
      encontrado = true
      campos[1] = hash
      campos[2] = String(hoy)
      return campos.join(':')
    })

    if (!encontrado) {
      return { status: 'fallo', detail: `el usuario "${user}" no existe en /etc/shadow de esta VM` }
    }

    await fs.writeFile(local, nuevas.join('\n'), { mode: 0o600 })
    await guestfish(['--rw', '--format=qcow2', '-a', diskPath, '-i'],
      `upload ${local} /etc/shadow\n`, { timeoutMs })

    // Verificacion real: se vuelve a bajar el archivo y se comprueba que el hash
    // que quedo escrito es EXACTAMENTE el que se genero. Es la ventaja de traer
    // el hash propio en vez de dejar que lo genere la herramienta.
    await guestfish(['--rw', '--format=qcow2', '-a', diskPath, '-i'],
      `download /etc/shadow ${local}\n`, { timeoutMs })
    const verif = await fs.readFile(local, 'utf8')
    const puesto = verif.split('\n').find((l) => l.split(':')[0] === user)
    if (!puesto || puesto.split(':')[1] !== hash) {
      return { status: 'fallo', detail: 'la contrasena no quedo escrita en el disco' }
    }

    return {
      status: 'aplicada',
      notes: 'Se aplico con la VM apagada. Si esta VM se creo con clave SSH, puede que SSH todavia no acepte contrasenas: encendela y volve a resetear para habilitarlo.'
    }
  } catch (err) {
    return { status: 'fallo', detail: err.message }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

module.exports = { ensureCredentialsOnline, ensureCredentialsOffline, buildCredentialScript }
