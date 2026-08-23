#!/usr/bin/env bash
#
# ============================================================================
#  Saca la particion de RECUPERACION de una plantilla de Windows.
#
#      sudo ./templates/sin-recuperacion.sh /var/lib/cibercp/templates/win11.qcow2
#
#  ------------------------------------------------------------------------
#  POR QUE HACE FALTA, Y POR QUE NO ALCANZA CON EL AUTOUNATTEND
#  ------------------------------------------------------------------------
#
#  `make-unattend.sh` pide UNA sola particion primaria que ocupe todo el disco.
#  Windows Setup igual arma tres: la de Sistema, la de C:, y una de RECUPERACION
#  (WinRE) que pone DETRAS de C:. Eso no se puede evitar desde el autounattend
#  --- el instalador la crea por su cuenta ---, asi que se saca despues.
#
#  ------------------------------------------------------------------------
#  QUE ROMPE SI SE LA DEJA
#  ------------------------------------------------------------------------
#
#  El disco de cada clon se crea del tamano que dice el plan --- 80 GB, por
#  ejemplo, sobre una plantilla de 40 ---. Pero el espacio nuevo queda DETRAS de
#  la de recuperacion, no de C:, y C: no puede crecer con otra particion en el
#  medio.
#
#  Peor: cloudbase-init trae `ExtendVolumesPlugin`, que extiende TODOS los
#  volumenes. Le da los 40 GB nuevos a la de recuperacion, Windows la monta como
#  D:, y el cliente ve "un disco vacio de 40 GB al lado del mio" con C: intacta.
#  Se reporto exactamente asi desde produccion.
#
#  Sin esa particion, C: es la ultima del disco y el espacio nuevo le toca a
#  ella. Comprobado sobre un clon de cada plantilla con el plan en 80 GB: C:
#  quedo en 79,90 GB (Windows 11) y 79,95 GB (Windows 10).
#
#  ------------------------------------------------------------------------
#  QUE SE PIERDE
#  ------------------------------------------------------------------------
#
#  El entorno de recuperacion. `reagentc` va a decir que esta deshabilitado. En
#  una maquina de sesion que se destruye al terminar no cumple ninguna funcion:
#  nadie va a reparar el arranque de un clon desechable.
#
#  CORRERLO ANTES DE PUBLICAR, o sobre una plantilla ya publicada que no tenga
#  clones vivos --- se reescribe la imagen que esos clones usan como backing
#  file ---.
# ============================================================================

set -euo pipefail

ORIGEN="${1:-}"
[[ -n "$ORIGEN" && -f "$ORIGEN" ]] || { echo "Uso: $0 <plantilla.qcow2>" >&2; exit 1; }
[[ $EUID -eq 0 ]] || { echo "Hay que correrlo como root." >&2; exit 1; }
command -v virt-resize >/dev/null || { echo "Falta virt-resize (apt install libguestfs-tools)." >&2; exit 1; }

log() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }

log "Particiones de $(basename "$ORIGEN")"
virt-filesystems -a "$ORIGEN" --long --parts -h

# La de recuperacion es la que va DESPUES de la de C:, o sea la ultima. Se pide
# confirmar mirando la lista de arriba en vez de adivinar: en una plantilla
# armada de otra forma podria no ser `sda3`.
ULTIMA=$(virt-filesystems -a "$ORIGEN" --parts | tail -1)
ANTERIOR=$(virt-filesystems -a "$ORIGEN" --parts | tail -2 | head -1)
[[ "$ULTIMA" != "$ANTERIOR" ]] || { echo "La imagen tiene una sola particion: no hay nada que sacar." >&2; exit 0; }

log "Se va a BORRAR $ULTIMA y darle su espacio a $ANTERIOR"
echo "    (revisa la lista de arriba: $ANTERIOR tiene que ser la de C:)"

TAM=$(qemu-img info --output=json "$ORIGEN" | python3 -c 'import json,sys; print(json.load(sys.stdin)["virtual-size"])')
NUEVO="$ORIGEN.nuevo"
VIEJO="${ORIGEN%.qcow2}.con-recuperacion.qcow2"

log "Copiando a una imagen nueva del mismo tamano ($((TAM / 1073741824)) GB)"
rm -f "$NUEVO"
qemu-img create -f qcow2 "$NUEVO" "$TAM" >/dev/null
virt-resize --delete "$ULTIMA" --expand "$ANTERIOR" "$ORIGEN" "$NUEVO"

log "Resultado"
virt-filesystems -a "$NUEVO" --long --parts -h

chown --reference="$ORIGEN" "$NUEVO"
chmod --reference="$ORIGEN" "$NUEVO"
mv "$ORIGEN" "$VIEJO"
mv "$NUEVO" "$ORIGEN"

log "Listo"
echo "    La imagen anterior quedo en $(basename "$VIEJO")."
echo "    NO la borres hasta haber arrancado un clon de la nueva: es la unica vuelta atras."
