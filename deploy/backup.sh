#!/usr/bin/env bash
#
# Respaldo del ESTADO del panel: base de datos + configuracion del host.
#
#   sudo ./deploy/backup.sh [destino]      # por defecto /var/backups/cibercp
#
# Que respalda y por que:
#
#   - La base entera. Es la fuente de verdad de todo lo que el panel administra:
#     usuarios, saldos, planes, VMs, pool de IPs, puertos publicados y el libro
#     mayor. Sin esto, reinstalar es empezar de cero.
#   - `backend/.env`. Lleva los secretos JWT: restaurar la base con secretos
#     nuevos deja a todos los usuarios deslogueados, y ademas la contraseña de la
#     base tiene que coincidir con la del usuario de MariaDB.
#   - La configuracion de red del host (interfaces.d, wg0.conf, reglas). Es lo
#     que tarda mas en reconstruirse a mano y lo que rompe todo si queda mal.
#
# Que NO respalda: los discos qcow2 de las VMs. Son cientos de GB y su respaldo
# es un problema distinto (snapshots, almacenamiento aparte). Este script existe
# para poder RECONSTRUIR EL PANEL, no para recuperar las VMs.

set -euo pipefail

DEST="${1:-/var/backups/cibercp}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$DEST/$STAMP"

[[ $EUID -eq 0 ]] || { echo "Hay que correrlo como root (lee .env y /etc/wireguard)." >&2; exit 1; }

# Las credenciales salen del .env del propio panel: no hay que repetirlas aca ni
# arriesgarse a que queden desincronizadas.
set -a; . "$REPO_DIR/backend/.env"; set +a

mkdir -p "$OUT"
chmod 700 "$DEST" "$OUT"

echo "==> Base de datos ($DB_NAME)"
# `--single-transaction` para no bloquear escrituras: el ciclo de cobro corre
# cada minuto y un LOCK TABLES le haria fallar el cobro justo durante el backup.
# `--routines --triggers` por completitud aunque hoy no haya.
mysqldump --single-transaction --routines --triggers \
  -h "${DB_HOST:-127.0.0.1}" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" \
  | gzip > "$OUT/base.sql.gz"

echo "==> Configuracion del panel"
cp "$REPO_DIR/backend/.env" "$OUT/backend.env"

echo "==> Configuracion de red del host"
mkdir -p "$OUT/red"
cp -a /etc/network/interfaces "$OUT/red/" 2>/dev/null || true
cp -a /etc/network/interfaces.d "$OUT/red/" 2>/dev/null || true
cp -a /etc/wireguard "$OUT/red/" 2>/dev/null || true
ip rule show            > "$OUT/red/ip-rule.txt"       2>/dev/null || true
ip route show table all > "$OUT/red/ip-route-all.txt"  2>/dev/null || true
iptables-save           > "$OUT/red/iptables.rules"    2>/dev/null || true
nft list ruleset        > "$OUT/red/nft-ruleset.txt"   2>/dev/null || true

echo "==> XML de los dominios libvirt"
mkdir -p "$OUT/libvirt"
for dom in $(virsh list --all --name 2>/dev/null); do
  [[ -n "$dom" ]] && virsh dumpxml "$dom" > "$OUT/libvirt/$dom.xml" 2>/dev/null || true
done

# El respaldo contiene la clave privada de WireGuard y los secretos JWT.
chmod -R go-rwx "$OUT"

echo
echo "Listo: $OUT"
du -sh "$OUT"
echo
echo "OJO: contiene secretos (JWT, clave de la base, clave privada de WireGuard)."
echo "Guardalo cifrado si sale de esta maquina."
