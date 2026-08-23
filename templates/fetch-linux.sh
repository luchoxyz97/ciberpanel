#!/usr/bin/env bash
#
# Descarga y VERIFICA las imágenes cloud de Linux del catálogo.
#
#   sudo ./templates/fetch-linux.sh              # todas las conocidas
#   sudo ./templates/fetch-linux.sh ubuntu       # solo una
#   sudo ./templates/fetch-linux.sh --list       # qué hay disponible
#
# Las imágenes cloud oficiales ya traen cloud-init adentro, así que "armar" una
# plantilla Linux es bajarla y comprobar que sirva. Lo que este script agrega
# sobre un `curl` a mano son las tres verificaciones que, si fallan, se
# descubrirían recién al crear la primera VM -- y ahí el síntoma no apunta a la
# plantilla:
#
#   1. Que sea qcow2 de verdad. Varias distros publican el archivo con extensión
#      .img y formato raw; clonarlo funciona pero ocupa el tamaño completo y
#      pierde el copy-on-write.
#   2. El tamaño virtual, que es el piso de `min_disk_gb`: un clon NUNCA puede
#      ser más chico que su backing file, y si se registra un mínimo menor el
#      alta falla al copiar el disco.
#   3. Que la descarga esté completa. Un corte a mitad deja un qcow2 truncado
#      que `qemu-img info` rechaza, y sin esta comprobación quedaría publicado.

set -euo pipefail

DEST="${TEMPLATES_DIR:-/var/lib/libvirt/templates}"

# slug|archivo destino|URL
# Se apunta a los canales "latest" de cada distro a propósito: una plantilla
# vieja arranca con paquetes vulnerables y lo primero que hace el usuario es un
# upgrade completo.
IMAGENES=(
  "ubuntu|ubuntu-26.04-cloud-amd64.qcow2|https://cloud-images.ubuntu.com/releases/26.04/release/ubuntu-26.04-server-cloudimg-amd64.img"
  "debian|debian-13-cloud-amd64.qcow2|https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2"
  "almalinux|almalinux-10-cloud-amd64.qcow2|https://repo.almalinux.org/almalinux/10/cloud/x86_64/images/AlmaLinux-10-GenericCloud-latest.x86_64.qcow2"
  "rocky|rocky-10-cloud-amd64.qcow2|https://download.rockylinux.org/pub/rocky/10/images/x86_64/Rocky-10-GenericCloud.latest.x86_64.qcow2"
  # Las bases de las plantillas de ESCRITORIO. Ver el final de este archivo.
  "arch|arch-cloud-amd64.qcow2|https://geo.mirror.pkgbuild.com/images/latest/Arch-Linux-x86_64-cloudimg.qcow2"
  # AlmaLinux 9 y no 10 a proposito: EPEL 10 todavia no publica Xfce --- de todo
  # el escritorio hay un solo paquete ---, y sin EPEL no hay Xfce en la familia EL.
  "almalinux9|almalinux-9-cloud-amd64.qcow2|https://repo.almalinux.org/almalinux/9/cloud/x86_64/images/AlmaLinux-9-GenericCloud-latest.x86_64.qcow2"
  # La base de Linux Mint: Mint no publica imagen cloud, publica su repositorio.
  # Mint 22.x es Ubuntu 24.04, asi que la base es esa. Ver `linux-xfce.sh`.
  "noble|ubuntu-24.04-cloud-amd64.qcow2|https://cloud-images.ubuntu.com/releases/noble/release/ubuntu-24.04-server-cloudimg-amd64.img"
)

log()  { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[aviso]\033[0m %s\n' "$*"; }

if [[ "${1:-}" == "--list" ]]; then
  printf '%-12s %s\n' SLUG ARCHIVO
  for e in "${IMAGENES[@]}"; do IFS='|' read -r s f _ <<< "$e"; printf '%-12s %s\n' "$s" "$f"; done
  exit 0
fi

[[ $EUID -eq 0 ]] || { echo "Hay que correrlo como root (escribe en $DEST)." >&2; exit 1; }
command -v qemu-img >/dev/null || { echo "Falta qemu-img (apt install qemu-utils)." >&2; exit 1; }

FILTRO="${1:-}"
mkdir -p "$DEST"
RESUMEN=()

for entrada in "${IMAGENES[@]}"; do
  IFS='|' read -r slug archivo url <<< "$entrada"
  [[ -n "$FILTRO" && "$FILTRO" != "$slug" ]] && continue

  ruta="$DEST/$archivo"
  log "$slug"

  if [[ -s "$ruta" ]] && qemu-img info "$ruta" >/dev/null 2>&1; then
    echo "    ya está y es válida"
  else
    # A un temporal y recién al final al destino: si la descarga se corta, no
    # queda un archivo a medias con el nombre bueno que el seed publicaría como
    # si estuviera completo.
    tmp="$ruta.parcial"
    echo "    descargando…"
    if ! curl -fL --progress-bar -o "$tmp" "$url"; then
      warn "no se pudo descargar $slug — se saltea"
      rm -f "$tmp"
      continue
    fi
    if ! qemu-img info "$tmp" >/dev/null 2>&1; then
      warn "$slug: la descarga no es una imagen de disco válida (¿el enlace cambió?) — se descarta"
      rm -f "$tmp"
      continue
    fi
    mv "$tmp" "$ruta"
  fi

  # Con python y no con grep: el JSON de qemu-img trae un nodo `children[0]`
  # ANTES de los campos de la imagen, y ese hijo tiene sus propios `format` y
  # `virtual-size` (el del archivo en disco, no el de la imagen). Un grep suelto
  # devuelve "file" y el tamaño comprimido -- que es justo el número que NO
  # sirve para calcular el mínimo de disco.
  read -r formato bytes < <(python3 -c "
import json,subprocess,sys
d = json.loads(subprocess.check_output(['qemu-img','info','--output=json',sys.argv[1]]))
print(d['format'], d['virtual-size'])
" "$ruta")
  gb=$(( (bytes + 1073741823) / 1073741824 ))   # hacia arriba: el mínimo no puede quedar corto

  if [[ "$formato" != "qcow2" ]]; then
    warn "$slug está en formato '$formato', no qcow2. Convertir con:"
    warn "  qemu-img convert -O qcow2 '$ruta' '$ruta.nuevo' && mv '$ruta.nuevo' '$ruta'"
  fi

  echo "    formato $formato · tamaño virtual ${gb} GB"
  RESUMEN+=("$(printf '%-12s %-40s %-6s min_disk_gb >= %s' "$slug" "$archivo" "$formato" "$gb")")
done

log "Resumen"
for r in "${RESUMEN[@]}"; do echo "  $r"; done

cat <<'FIN'

Para registrarlas en el catálogo:

  cd backend && npx knex seed:run --specific=03_os_templates.js

El seed solo registra las plantillas cuyo archivo EXISTE y es idempotente:
reejecutarlo actualiza los metadatos sin duplicar filas ni desasociar VMs.

Si agregás una distro que no está en el seed, cargala desde el panel
(Plantillas → Nueva) y poné `min_disk_gb` en el valor de arriba o más:
un clon nunca puede ser más chico que su backing file.

Y para las plantillas de ESCRITORIO no alcanza con bajar la imagen. Las imágenes
cloud vienen sin entorno gráfico y --lo que no se ve venir-- a veces con un
kernel recortado que NO TRAE DRIVERS DE VIDEO. El armado completo está en dos
scripts, que se corren UNA vez adentro de una VM recién creada desde la base
correspondiente y la dejan lista para publicar:

  templates/payload/debian-xfce.sh    Debian, con la estética oscura de Kali
  templates/payload/linux-xfce.sh     Arch, AlmaLinux 9 y Linux Mint

Los dos dejan lo mismo: XFCE afinado para que la consola vaya fluida (sin
compositor y sin animaciones), Brave, el agente de SPICE, y autologin --sin
sesión no hay agente, y sin agente la pantalla no sigue el tamaño de la ventana.
Cada cosa que hacen tiene su porqué escrito ahí.
FIN
