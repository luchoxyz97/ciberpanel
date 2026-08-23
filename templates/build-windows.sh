#!/bin/bash
# ============================================================================
#  Arma una plantilla Windows desatendida de punta a punta.
#
#  Define una VM temporal con la ISO de instalacion + los drivers virtio + el
#  ISO de respuestas, la arranca, y Windows se instala solo. setup.ps1 termina
#  en `sysprep /generalize /shutdown`, asi que el apagado de la VM ES la senal
#  de que la plantilla quedo lista.
#
#  Uso: build-windows.sh <slug> <ruta-iso-instalacion>
# ============================================================================
set -euo pipefail

SLUG="$1"; INSTALL_ISO="$2"
BUILD="${CIBERCP_BUILD_DIR:-/var/lib/libvirt/build}"
# Se toma la ISO de virtio mas nueva que haya en vez de fijar una version: al
# actualizarla, el build seguia usando la vieja sin decir nada.
VIRTIO_ISO="${VIRTIO_ISO:-$(ls -1 /var/lib/libvirt/isos/virtio-win*.iso 2>/dev/null | sort -V | tail -1)}"
[ -n "$VIRTIO_ISO" ] && [ -f "$VIRTIO_ISO" ] || { echo "No encuentro ninguna ISO virtio-win en /var/lib/libvirt/isos/. Corre templates/fetch-payload.sh" >&2; exit 1; }
DISK="$BUILD/$SLUG/$SLUG.qcow2"
DOMAIN="cibercp-build-$SLUG"
DISK_GB=40

[ -f "$INSTALL_ISO" ] || { echo "No existe la ISO: $INSTALL_ISO" >&2; exit 1; }
[ -f "$BUILD/$SLUG/unattend.iso" ] || { echo "Falta unattend.iso: corre make-unattend.sh" >&2; exit 1; }

# Arrancar de cero si se reintenta el build.
virsh destroy  "$DOMAIN" 2>/dev/null || true
virsh undefine "$DOMAIN" 2>/dev/null || true
rm -f "$DISK"

qemu-img create -f qcow2 "$DISK" "${DISK_GB}G" >/dev/null
echo "[build] disco $DISK (${DISK_GB}G)"

# Notas de diseno del dominio de build:
#  - video 'qxl': WinPE no tiene el driver de virtio-gpu -- con virtio la
#    pantalla queda negra y no se puede supervisar --, y qxl ademas cae solo en
#    modo VGA compatible mientras el instalador no tenga su driver.
#  - red en 'vmlan': el bridge existe pero esta DOWN, asi que la VM queda
#    aislada. Todo lo que necesita (drivers, cloudbase-init) viaja en los ISOs,
#    no hace falta internet y no se toca la red de produccion.
#  - boot cdrom antes que hd: el disco arranca vacio.
cat > "$BUILD/$SLUG/domain.xml" <<XML
<domain type='kvm'>
  <name>$DOMAIN</name>
  <memory unit='GiB'>8</memory>
  <currentMemory unit='GiB'>8</currentMemory>
  <vcpu placement='static'>8</vcpu>
  <os>
    <type arch='x86_64' machine='pc-q35-10.0'>hvm</type>
    <boot dev='cdrom'/>
    <boot dev='hd'/>
  </os>
  <features><acpi/><apic/><hyperv><relaxed state='on'/><vapic state='on'/><spinlocks state='on' retries='8191'/></hyperv></features>
  <cpu mode='host-passthrough' check='none' migratable='on'/>
  <clock offset='localtime'>
    <timer name='rtc' tickpolicy='catchup'/>
    <timer name='pit' tickpolicy='delay'/>
    <timer name='hpet' present='no'/>
    <timer name='hypervclock' present='yes'/>
  </clock>
  <on_poweroff>destroy</on_poweroff>
  <on_reboot>restart</on_reboot>
  <on_crash>destroy</on_crash>
  <devices>
    <disk type='file' device='disk'>
      <driver name='qemu' type='qcow2' discard='unmap'/>
      <source file='$DISK'/>
      <target dev='vda' bus='virtio'/>
    </disk>
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='$INSTALL_ISO'/>
      <target dev='sda' bus='sata'/>
      <readonly/>
    </disk>
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='$VIRTIO_ISO'/>
      <target dev='sdb' bus='sata'/>
      <readonly/>
    </disk>
    <disk type='file' device='cdrom'>
      <driver name='qemu' type='raw'/>
      <source file='$BUILD/$SLUG/unattend.iso'/>
      <target dev='sdc' bus='sata'/>
      <readonly/>
    </disk>
    <interface type='bridge'>
      <source bridge='vmlan'/>
      <model type='virtio'/>
    </interface>
    <graphics type='spice' port='-1' autoport='yes' listen='127.0.0.1'>
      <listen type='address' address='127.0.0.1'/>
    </graphics>
    <video><model type='qxl'/></video>
    <input type='tablet' bus='usb'/>
    <input type='keyboard' bus='ps2'/>
    <channel type='unix'>
      <target type='virtio' name='org.qemu.guest_agent.0'/>
    </channel>
    <memballoon model='virtio'/>
    <audio id='1' type='none'/>
  </devices>
</domain>
XML

virsh define "$BUILD/$SLUG/domain.xml" >/dev/null
virsh start  "$DOMAIN" >/dev/null
echo "[build] $DOMAIN arrancado"

# "Press any key to boot from CD or DVD": la ventana dura ~5s. Se mandan unas
# pocas teclas al principio; si no se aprieta ninguna, el BIOS pasa al disco
# vacio y el build no arranca nunca. Son inofensivas una vez que entro el
# instalador, que de ahi en mas va guiado por autounattend.xml.
for i in 1 2 3 4 5 6 7 8; do
  sleep 2
  virsh send-key "$DOMAIN" --codeset linux KEY_ENTER >/dev/null 2>&1 || true
done

echo "[build] instalacion desatendida en curso; el apagado del dominio indica que termino"
virsh domstate "$DOMAIN"

cat <<'FIN'

Cuando termine, y ANTES de publicar la plantilla:

  sudo ./templates/sin-recuperacion.sh <la imagen.qcow2>

Windows Setup arma tres particiones aunque el autounattend pida una sola: la de
Sistema, la de C:, y una de RECUPERACION que pone DETRAS de C:. Esa tercera hace
que el disco de cada clon no le llegue a C: --- el espacio nuevo queda detras de
ella, y cloudbase-init se lo termina dando a ella ---, asi que el cliente ve un
disco vacio al lado del suyo y C: del tamano de la plantilla. El script la saca.
El porque completo esta escrito ahi adentro.
FIN
