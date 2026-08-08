#!/usr/bin/env bash
#
# Regenera /etc/nginx/conf.d/cloudflare-realip.conf con los rangos oficiales de
# Cloudflare, para que nginx vea la IP REAL del cliente y no la del edge.
#
# Por que hace falta: con los dos nombres proxeados, todas las conexiones llegan
# desde un rango de Cloudflare. Sin esto, `$remote_addr` es el edge, el backend
# recibe siempre lo mismo y el rate limit de login pasa a ser un cupo global
# compartido por todo internet.
#
# Por que es seguro: el modulo real_ip solo hace caso a `CF-Connecting-IP`
# cuando la conexion viene de uno de estos rangos. Una conexion directa a la IP
# del origen -- que sigue siendo alcanzable -- no puede falsear ese encabezado.
#
# Cloudflare cambia esta lista muy de vez en cuando y sin avisar. Correr esto
# despues de cualquier "veo la IP de Cloudflare en la bitacora".
#
#   sudo deploy/nginx/cloudflare-realip.sh && sudo systemctl reload nginx
#
set -euo pipefail

DEST=${DEST:-/etc/nginx/conf.d/cloudflare-realip.conf}
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

v4=$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v4)
v6=$(curl -fsS --max-time 20 https://www.cloudflare.com/ips-v6)

# Sin esta guarda, un endpoint que devuelve vacio o una pagina de error dejaria
# el archivo sin un solo `set_real_ip_from` -- y el sintoma seria justo el que
# esto viene a arreglar, pero silencioso y ya "resuelto" en el historial.
if [ "$(printf '%s\n%s\n' "$v4" "$v6" | grep -c '/')" -lt 20 ]; then
  echo "cloudflare-realip: la lista descargada es sospechosamente corta, se aborta" >&2
  exit 1
fi

{
  echo "# GENERADO por deploy/nginx/cloudflare-realip.sh el $(date -Is) -- no editar a mano."
  echo "# Fuente: https://www.cloudflare.com/ips-v4 y /ips-v6"
  echo
  printf '%s\n%s\n' "$v4" "$v6" | sed 's/^/set_real_ip_from /; s/$/;/'
  echo
  echo "real_ip_header CF-Connecting-IP;"
} > "$TMP"

install -m 0644 "$TMP" "$DEST"
echo "cloudflare-realip: escrito $DEST ($(grep -c set_real_ip_from "$DEST") rangos)"

nginx -t
echo "cloudflare-realip: falta aplicarlo -> systemctl reload nginx"
