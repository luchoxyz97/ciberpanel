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

# Brave. Se baja el instalador AUTONOMO --el que trae el navegador adentro y no
# lo descarga-- y de ahi se saca `chrome.7z`, que es el arbol entero del
# programa.
#
# Y de ahi y no del instalador, porque el instalador NO SE PUEDE USAR: es un
# metainstalador de Omaha --el actualizador de Chrome-- y lanzado desde la
# sesion 0, que es donde corre el agente de QEMU durante el armado, se queda
# esperando para siempre sin escribir una sola linea de log. Probado con
# `--system-level` y con `/silent /install` mas el tag: las dos veces igual.
#
# `payload/instalar-brave.ps1` despliega ese arbol a mano y lo registra. Ademas
# de que funciona, deja la plantilla SIN el servicio actualizador de Brave
# corriendo de fondo, que en una maquina que vive quince minutos es puro consumo.
BRAVE_VER="${BRAVE_VER:-1.93.138}"
BRAVE_URL="${BRAVE_URL:-https://github.com/brave/brave-browser/releases/download/v${BRAVE_VER}/BraveBrowserStandaloneSilentSetup.exe}"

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

# El agente de escritorio de SPICE --el que hace que el escritorio siga el tamano
# de la ventana de la consola-- YA NO SE BAJA: viene en el ISO de virtio, como
# `Spice Agent`. Bajar ademas el bundle suelto de spice-space dejaba DOS agentes
# instalados, cada uno con su servicio, peleando por el mismo puerto del canal
# virtio hasta que los dos se rendian --- y el resultado no era "uno de los dos
# anda": era ninguno. Ver templates/payload/setup.ps1.

log "Brave $BRAVE_VER"
if [[ -s "$PAYLOAD/chrome.7z" ]]; then
  echo "    ya está: $(du -h "$PAYLOAD/chrome.7z" | cut -f1)"
else
  TMP="$(mktemp -d)"
  trap 'rm -rf "$TMP"' EXIT
  curl -fL --progress-bar -o "$TMP/brave.exe" "$BRAVE_URL"
  # El instalador autonomo es un ejecutable con un tar adentro y el payload
  # pegado atras. `chrome.7z` se saca de una instalacion desempaquetada, asi que
  # se lo extrae con 7z en dos pasos.
  if ! command -v 7z >/dev/null 2>&1; then
    echo "    FALTA 7z (apt install p7zip-full). Se deja el instalador sin desempaquetar." >&2
    mv "$TMP/brave.exe" "$PAYLOAD/BraveBrowserStandaloneSilentSetup.exe"
  else
    7z x -y -o"$TMP/x" "$TMP/brave.exe" >/dev/null 2>&1 || true
    FUENTE="$(find "$TMP/x" -name 'chrome.7z' | head -1)"
    if [[ -n "$FUENTE" ]]; then
      mv "$FUENTE" "$PAYLOAD/chrome.7z"
      echo "    descargado: $(du -h "$PAYLOAD/chrome.7z" | cut -f1)"
    else
      echo "    no se pudo extraer chrome.7z del instalador." >&2
      echo "    Alternativa comprobada: instalar Brave a mano en una VM y sacarlo de" >&2
      echo "    %LOCALAPPDATA%\\BraveSoftware\\Brave-Browser\\Application\\<version>\\Installer\\chrome.7z" >&2
    fi
  fi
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
