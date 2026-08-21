#!/usr/bin/env bash
#
# Descarga lo que hace falta para armar plantillas Windows y que NO puede ir al
# repositorio: el instalador de cloudbase-init (62 MB), las herramientas de
# escritorio de SPICE (10 MB) y la ISO de drivers virtio (~700 MB). Son binarios
# de terceros, pesados y con su propia cadencia de versiones; versionarlos haria
# el repo inmanejable y quedarian viejos igual.
#
#   sudo ./templates/fetch-payload.sh
#
# Idempotente: no vuelve a bajar lo que ya esta.
#
# Lo que este script NO baja son las ISOs de instalacion de Windows: hay que
# conseguirlas por los canales de Microsoft y dejarlas en /var/lib/libvirt/isos.

set -euo pipefail

AQUI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PAYLOAD="$AQUI/payload"
ISOS="${ISOS_DIR:-/var/lib/libvirt/isos}"

# Ultima estable de la serie 0.1.x. Se fija una version concreta y no "latest"
# a proposito: un build reproducible no puede depender de que el ultimo virtio
# publicado siga siendo compatible.
VIRTIO_VER="${VIRTIO_VER:-0.1.285}"
VIRTIO_URL="https://fedorapeople.org/groups/virt/virtio-win/direct-downloads/archive-virtio/virtio-win-${VIRTIO_VER}-1/virtio-win-${VIRTIO_VER}.iso"
CBI_URL="${CBI_URL:-https://cloudbase.it/downloads/CloudbaseInitSetup_x64.msi}"
# El agente de escritorio de SPICE para Windows. NO viene en el ISO de virtio
# --que si trae los drivers `qxl` y `qxldod`-- y es lo que hace que la pantalla
# del huesped siga el tamano de la ventana de la consola. Sin el, la consola
# funciona y suena, pero el escritorio se queda con la resolucion de arranque.
SPICE_TOOLS_URL="${SPICE_TOOLS_URL:-https://www.spice-space.org/download/windows/spice-guest-tools/spice-guest-tools-latest.exe}"

log() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }

[[ $EUID -eq 0 ]] || { echo "Hay que correrlo como root (escribe en /var/lib/libvirt)." >&2; exit 1; }

mkdir -p "$ISOS" "$PAYLOAD"

log "cloudbase-init"
if [[ -s "$PAYLOAD/CloudbaseInitSetup_x64.msi" ]]; then
  echo "    ya está: $(du -h "$PAYLOAD/CloudbaseInitSetup_x64.msi" | cut -f1)"
else
  curl -fL --progress-bar -o "$PAYLOAD/CloudbaseInitSetup_x64.msi" "$CBI_URL"
  echo "    descargado: $(du -h "$PAYLOAD/CloudbaseInitSetup_x64.msi" | cut -f1)"
fi

log "herramientas de escritorio de SPICE"
if [[ -s "$PAYLOAD/spice-guest-tools.exe" ]]; then
  echo "    ya está: $(du -h "$PAYLOAD/spice-guest-tools.exe" | cut -f1)"
else
  curl -fL --progress-bar -o "$PAYLOAD/spice-guest-tools.exe" "$SPICE_TOOLS_URL"
  echo "    descargado: $(du -h "$PAYLOAD/spice-guest-tools.exe" | cut -f1)"
fi

log "drivers virtio-win $VIRTIO_VER"
DEST="$ISOS/virtio-win-${VIRTIO_VER}.iso"
if [[ -s "$DEST" ]]; then
  echo "    ya está: $(du -h "$DEST" | cut -f1)"
else
  curl -fL --progress-bar -o "$DEST" "$VIRTIO_URL"
  echo "    descargado: $(du -h "$DEST" | cut -f1)"
fi

log "ISOs de instalación presentes en $ISOS"
ls -1sh "$ISOS"/*.iso 2>/dev/null | grep -vi virtio || echo "    NINGUNA. Conseguí la de Windows por los canales de Microsoft y dejala acá."

cat <<'FIN'

Listo. Siguiente paso, para cada edición de Windows:

  templates/make-unattend.sh <slug> <índice-wim> <dir-virtio> <GVLK>
  templates/build-windows.sh <slug> /var/lib/libvirt/isos/<instalación>.iso

Los índices, las carpetas de drivers por versión y las claves GVLK están en
docs/plantillas.md.
FIN
