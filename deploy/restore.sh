#!/usr/bin/env bash
#
# Restaura un respaldo hecho con deploy/backup.sh sobre una instalacion nueva.
#
#   sudo ./deploy/restore.sh /var/backups/cibercp/20260101-120000
#
# El orden importa y es este:
#
#   1. Se restaura `.env` PRIMERO, porque de ahi salen las credenciales con las
#      que se importa la base. Ademas trae los secretos JWT originales: con
#      secretos nuevos, todas las sesiones y los refresh tokens guardados dejan
#      de valer.
#   2. Se recrea el usuario de MariaDB con la contraseña del `.env` restaurado.
#      Sin este paso la base importa bien pero el backend no puede conectarse, y
#      el error ("Access denied") no apunta para nada al backup.
#   3. Recien despues se importa el volcado.
#
# La red del host NO se restaura sola: se dejan los archivos a mano y se avisa.
# Pisar `/etc/network/interfaces` de una maquina que ya tiene red es la forma
# mas rapida de quedarse sin acceso al host.

set -euo pipefail

SRC="${1:-}"
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

[[ $EUID -eq 0 ]] || { echo "Hay que correrlo como root." >&2; exit 1; }
[[ -n "$SRC" && -d "$SRC" ]] || { echo "Uso: $0 <directorio-del-respaldo>" >&2; exit 1; }
[[ -f "$SRC/base.sql.gz" ]] || { echo "No encuentro $SRC/base.sql.gz" >&2; exit 1; }

echo "==> Restaurando backend/.env"
if [[ -f "$REPO_DIR/backend/.env" ]]; then
  cp "$REPO_DIR/backend/.env" "$REPO_DIR/backend/.env.previo-$(date +%s)"
  echo "    (el .env que habia quedo guardado como .env.previo-*)"
fi
cp "$SRC/backend.env" "$REPO_DIR/backend/.env"
chmod 600 "$REPO_DIR/backend/.env"

set -a; . "$REPO_DIR/backend/.env"; set +a

echo "==> Recreando la base y el usuario '$DB_USER'"
mysql <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
ALTER USER '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL

echo "==> Importando el volcado"
gunzip -c "$SRC/base.sql.gz" | mysql -h "${DB_HOST:-127.0.0.1}" -u "$DB_USER" -p"$DB_PASSWORD" "$DB_NAME"

echo "==> Aplicando migraciones pendientes"
# Por si el respaldo es de una version mas vieja que el codigo que se acaba de
# clonar. Las migraciones son incrementales: las ya aplicadas se saltean solas.
cd "$REPO_DIR/backend" && npx knex migrate:latest

echo "==> Reiniciando el backend"
systemctl restart cibercp-backend 2>/dev/null || echo "    (el servicio todavia no esta instalado: corre deploy/install.sh)"

cat <<FIN

======================================================================
 Base y configuracion restauradas.

 FALTA la red del host, que no se toca sola para no dejarte sin acceso.
 Los archivos del respaldo estan en:

   $SRC/red/

 Compara y copia a mano lo que corresponda:
   - interfaces.d/wanip y interfaces.d/vmlan  -> /etc/network/interfaces.d/
   - wireguard/wg0.conf y wireguard/wg2.conf  -> /etc/wireguard/
   - iptables.rules                           -> revisar contra iptables-save

 Despues, y EN ESTE ORDEN (wg2 necesita la direccion que le pone wg0):
   ifup wanip && ifup vmlan
   systemctl restart wg-quick@wg0
   systemctl restart wg-quick@wg2   # si usas la VPN de acceso; ver install.sh
                                    # punto 3 para el drop-in que la ordena
 Y reconciliar el firewall del panel:
   curl -X POST http://<host>:8081/api/network/resync -H 'Authorization: Bearer <token>'

 Las VMs: si los qcow2 siguen en /var/lib/libvirt/images, se redefinen con
   for f in $SRC/libvirt/*.xml; do virsh define "\$f"; done
 Un `define` no repone el autostart, asi que las que tenian que volver solas
 tras un reinicio hay que encenderlas una vez desde el panel: eso lo remarca.
======================================================================

FIN
