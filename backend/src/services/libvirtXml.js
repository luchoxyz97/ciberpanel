'use strict'

/**
 * Generacion pura (sin I/O) del XML de dominio libvirt, clonando el patron
 * relevado en las VMs adoptadas (`luchoxyz97`, `pterodactyl`, `vmdev`):
 * pc-q35, cpu host-passthrough, disco vda virtio con discard=unmap, interfaz
 * bridge sin nwfilter, VNC autoport con listen SIEMPRE explicito en 127.0.0.1
 * (a diferencia de `vmdev`, que lo dejaba implicito), watchdog itco, rng
 * virtio, guest-agent, memballoon, input tablet usb.
 *
 * Se usan template literals en vez de una libreria de XML: el patron es fijo y
 * no amerita una dependencia nueva.
 *
 * Lo que cambia segun el SO huesped (`osFamily`):
 *  - reloj: Windows espera la RTC en hora local; Linux, en UTC. Errarle deja
 *    la VM con varias horas de desfasaje.
 *  - enlightenments Hyper-V: sin ellos, Windows sobre KVM consume CPU de mas
 *    y el reloj deriva.
 *  - video: `virtio` solo funciona si el huesped tiene el driver virtio-gpu.
 *    En Windows se usa `vga`, que anda siempre, para no arriesgar una consola
 *    VNC en negro (el rendimiento es irrelevante para una consola).
 */

function escapeXmlAttr (value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/**
 * @param {object} opts
 * @param {string} opts.name
 * @param {string} opts.uuid
 * @param {number} opts.vcpus
 * @param {number} opts.memoryMb
 * @param {string} opts.diskPath
 * @param {string} opts.mac
 * @param {string} opts.bridge - nombre de la interfaz del host (network_bridges.name)
 * @param {boolean} [opts.isolated=false] - aislamiento de puerto del bridge (VMs NAT)
 * @param {'linux'|'windows'} [opts.osFamily='linux']
 * @param {string} [opts.vncListenAddr='127.0.0.1']
 * @param {string} [opts.seedIsoPath] - si se pasa, agrega un cdrom con el seed NoCloud
 * @param {string} [opts.installIsoPath] - ISO de instalacion montada en la bandeja `sdc`
 * @param {string} [opts.driversIsoPath] - ISO de drivers virtio, bandeja fija `sdd`
 * @param {string} [opts.kitIsoPath] - kit de aprovisionamiento de plantilla, bandeja fija `sde`
 */
function buildDomainXml (opts) {
  const {
    name, uuid, vcpus, memoryMb, diskPath, mac, bridge, isolated = false,
    osFamily = 'linux', vncListenAddr = '127.0.0.1', seedIsoPath,
    installIsoPath = null, driversIsoPath = null, kitIsoPath = null
  } = opts

  // Aislamiento de puerto del bridge: la VM no puede hablar en L2 con las otras
  // VMs colgadas del mismo bridge, solo con el propio bridge (o sea, el host).
  // Es lo que convierte al firewall este-oeste de nftGenerator en algo REAL: sin
  // esto el trafico VM-a-VM se resuelve dentro del switch y el hook `forward`
  // del host no lo ve nunca -- ademas `br_netfilter` no esta cargado, asi que
  // nftables tampoco intercepta lo puenteado.
  //
  // Va JUNTO con el prefijo /32 del huesped (ver vmProvisioning): el /32 hace
  // que la VM MANDE todo al host, y la isolation le impide hacer otra cosa
  // aunque le cambien la mascara desde adentro. Uno solo de los dos no alcanza:
  // con /24 e isolation, el ARP al vecino se pierde y el este-oeste queda ROTO
  // en vez de filtrado.
  //
  // Soportado desde libvirt 6.1.0 (aca 11.3.0). Las VMs con IP dedicada NO lo
  // llevan: su trafico ya pasa por el host igual, porque su gateway (10.0.0.3)
  // esta fuera de su /32.
  const isolatedXml = isolated ? "\n      <port isolated='yes'/>" : ''

  const isWindows = osFamily === 'windows'
  const memoryKib = memoryMb * 1024
  const videoModel = isWindows ? 'vga' : 'virtio'
  const clockOffset = isWindows ? 'localtime' : 'utc'

  const hypervXml = isWindows
    ? `
    <hyperv>
      <relaxed state='on'/>
      <vapic state='on'/>
      <spinlocks state='on' retries='8191'/>
      <vpindex state='on'/>
      <synic state='on'/>
      <stimer state='on'/>
      <frequencies state='on'/>
    </hyperv>`
    : ''

  const hypervClockXml = isWindows ? "\n    <timer name='hypervclock' present='yes'/>" : ''

  const seedDiskXml = seedIsoPath
    ? `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='${escapeXmlAttr(seedIsoPath)}'/>
      <target dev='sdb' bus='sata'/>
      <readonly/>
    </disk>`
    : ''

  // ---- Arranque: orden POR DISPOSITIVO, no `<os><boot dev='hd'/>` ----------
  //
  // El modelo global permite un solo orden para todo el dominio y hay que
  // reescribir el bloque `<os>` entero para cambiarlo. Con el orden declarado en
  // cada disco, montar un ISO es mover un numero, y ademas es el modelo que ya
  // usan las VMs adoptadas del host -- asi que deja de haber dos formas.
  //
  // Los targets son fijos y no se pisan: `sdb` es del seed de cloud-init (que ya
  // existia), `sdc` la bandeja de instalacion, `sdd` la de drivers y `sde` la
  // del kit de plantilla.
  const discoOrden = installIsoPath ? 2 : 1

  // La bandeja de instalacion va SIEMPRE, aunque este vacia. Es lo que permite
  // insertar un medio despues sin agregarle un dispositivo a un dominio vivo:
  // `change-media` cambia el contenido de una bandeja que ya existe, y eso si
  // funciona en caliente. Sin la bandeja, montar exigiria `attach-device`.
  const installCdromXml = `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>${installIsoPath ? `
      <source file='${escapeXmlAttr(installIsoPath)}'/>` : ''}
      <target dev='sdc' bus='sata'/>
      <readonly/>${installIsoPath ? `
      <boot order='1'/>` : ''}
    </disk>`

  // Los drivers virtio, para las VMs vacias. El disco sigue siendo virtio -- que
  // es el rapido--, y un instalador de Windows no ve un disco virtio sin cargar
  // antes el driver: con esta segunda bandeja lo carga desde ahi, sin tener que
  // expulsar el instalador. Sin `<boot order>` a proposito: nunca se arranca de
  // aca.
  const driversCdromXml = driversIsoPath
    ? `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='${escapeXmlAttr(driversIsoPath)}'/>
      <target dev='sdd' bus='sata'/>
      <readonly/>
    </disk>`
    : ''

  // El kit de aprovisionamiento, mientras se esta armando una plantilla. Es un
  // medio TRANSITORIO -- vive lo que dura el armado-- pero va en el XML igual
  // que los demas, y no insertado en caliente, porque `setup.ps1` reinicia la VM
  // varias veces y tiene que seguir encontrandolo despues de cada reinicio. Sin
  // `<boot order>`: nunca se arranca de aca.
  const kitCdromXml = kitIsoPath
    ? `
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='${escapeXmlAttr(kitIsoPath)}'/>
      <target dev='sde' bus='sata'/>
      <readonly/>
    </disk>`
    : ''

  return `<domain type='kvm'>
  <name>${escapeXmlAttr(name)}</name>
  <uuid>${escapeXmlAttr(uuid)}</uuid>
  <memory unit='KiB'>${memoryKib}</memory>
  <currentMemory unit='KiB'>${memoryKib}</currentMemory>
  <vcpu placement='static'>${vcpus}</vcpu>
  <os>
    <type arch='x86_64' machine='pc-q35-10.0'>hvm</type>
  </os>
  <features>
    <acpi/>
    <apic/>${hypervXml}
  </features>
  <cpu mode='host-passthrough' check='none' migratable='on'/>
  <clock offset='${clockOffset}'>
    <timer name='rtc' tickpolicy='catchup'/>
    <timer name='pit' tickpolicy='delay'/>
    <timer name='hpet' present='no'/>${hypervClockXml}
  </clock>
  <on_poweroff>destroy</on_poweroff>
  <on_reboot>restart</on_reboot>
  <on_crash>destroy</on_crash>
  <devices>
    <disk type='file' device='disk'>
      <driver name='qemu' type='qcow2' discard='unmap'/>
      <source file='${escapeXmlAttr(diskPath)}'/>
      <target dev='vda' bus='virtio'/>
      <boot order='${discoOrden}'/>
    </disk>${seedDiskXml}${installCdromXml}${driversCdromXml}${kitCdromXml}
    <interface type='bridge'>
      <source bridge='${escapeXmlAttr(bridge)}'/>
      <mac address='${escapeXmlAttr(mac)}'/>
      <model type='virtio'/>${isolatedXml}
    </interface>
    <graphics type='vnc' port='-1' autoport='yes' listen='${escapeXmlAttr(vncListenAddr)}'>
      <listen type='address' address='${escapeXmlAttr(vncListenAddr)}'/>
    </graphics>
    <video>
      <model type='${videoModel}'/>
    </video>
    <input type='tablet' bus='usb'/>
    <input type='mouse' bus='ps2'/>
    <input type='keyboard' bus='ps2'/>
    <!-- Consola serie: es lo que sirve la pestana de texto del panel
         (services/serialConsole.js abre este pty). Sin estos dos dispositivos
         la VM arranca igual pero la consola de texto no tiene por donde
         conectarse. Las imagenes cloud de Linux ya traen console=ttyS0
         habilitado en el kernel. -->
    <serial type='pty'>
      <target type='isa-serial' port='0'>
        <model name='isa-serial'/>
      </target>
    </serial>
    <console type='pty'>
      <target type='serial' port='0'/>
    </console>
    <channel type='unix'>
      <target type='virtio' name='org.qemu.guest_agent.0'/>
    </channel>
    <rng model='virtio'>
      <backend model='random'>/dev/urandom</backend>
    </rng>
    <watchdog model='itco' action='reset'/>
    <memballoon model='virtio'/>
    <audio id='1' type='none'/>
  </devices>
</domain>`
}

module.exports = { buildDomainXml, escapeXmlAttr }
