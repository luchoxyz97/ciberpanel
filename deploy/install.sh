#!/usr/bin/env bash
#
# Instalador de LuchoVMs sobre una maquina Debian 13 limpia.
#
#   sudo ./deploy/install.sh
#
# Que hace: paquetes, base de datos, .env, migraciones, seeds, build del
# frontend, unidad systemd y los directorios de libvirt.
#
# Que NO hace, a proposito, porque depende de datos que el script no puede
# adivinar y equivocarse ahi deja el host sin red:
#
#   - el tunel WireGuard (`wg0`), que lleva claves privadas;
#   - los bridges `wanip`/`vmlan` (plantillas en deploy/network/);
#   - las reglas de `ip filter`/`ip mangle` del host;
#   - los certificados TLS (eso es un `certbot --nginx`).
#
# Todo eso esta paso a paso en docs/instalacion.md. El script avisa al final
# que falta.
#
# Es IDEMPOTENTE: se puede volver a correr sobre una instalacion existente sin
# romper nada. No pisa un `.env` que ya exista ni vuelve a sembrar datos.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND_DEST="${FRONTEND_DEST:-/var/www/cibercp-frontend}"
SERVICE_NAME="cibercp-backend"

log()  { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[aviso]\033[0m %s\n' "$*"; }
die()  { printf '\033[1;31m[error]\033[0m %s\n' "$*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "Hay que correrlo como root (sudo)."

# --- 1. Paquetes -------------------------------------------------------------
log "Instalando paquetes del sistema"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq \
  qemu-kvm libvirt-daemon-system libvirt-clients virtinst \
  cloud-image-utils qemu-utils \
  mariadb-server \
  nftables conntrack iproute2 bridge-utils \
  nginx \
  curl ca-certificates git rsync \
  libguestfs-tools genisoimage wimtools libxml2-utils \
  qemu-system-modules-spice spice-vdagent

# Las cuatro ultimas no son opcionales, aunque el panel arranque sin ellas:
#
#   libguestfs-tools  Mirar y escribir ADENTRO del disco de una VM apagada. Es
#                     como el panel le pone la contrasena a un Windows recien
#                     clonado (`windowsFirstBoot.js`), como detecta el sistema
#                     operativo de una VM que no tiene agente (`osInspect.js`) y
#                     como sella una imagen al publicarla como plantilla.
#                     Faltaba desde siempre en este script: en el host original
#                     entro como dependencia de otra cosa, y una instalacion
#                     nueva se quedaba sin credenciales de Windows sin que nada
#                     lo dijera hasta que un cliente no podia entrar.
#   genisoimage       Arma el seed NoCloud y el kit de plantilla. Hoy lo arrastra
#                     `cloud-image-utils`, pero depender de eso es depender de
#                     una dependencia ajena que puede cambiar.
#   wimtools          Lee que ediciones trae un ISO de Windows, para el armado
#                     desatendido desde el panel.
#   libxml2-utils     `xmllint`. Valida el answer file ANTES de empaquetarlo:
#                     Windows Setup rechaza uno mal formado en silencio y para
#                     enterarse hay que mirar la consola media hora despues.
#
#   qemu-system-modules-spice
#                     LA CONSOLA DEL PANEL. Sin este paquete qemu no tiene
#                     soporte de SPICE -- `-spice help` responde "There is no
#                     option group 'spice'" -- y `virsh domcapabilities` no lista
#                     ni `spice` entre los tipos de graficos ni `qxl` entre los
#                     modelos de video. Toda VM que el panel defina queda sin
#                     consola. Se comprueba con:
#                       virsh domcapabilities | grep -A8 '<graphics'
#   spice-vdagent     No hace falta para SERVIR la consola, pero arrastra
#                     `spice-vdagentd` y las herramientas de diagnostico. El que
#                     importa de verdad es el que va ADENTRO de cada VM: es lo
#                     que hace que la pantalla siga el tamano de la ventana.

# Node 22: el del repositorio de Debian es mas viejo que lo que pide el backend
# (usa `node --watch` y APIs recientes). Se instala desde NodeSource.
if ! command -v node >/dev/null || [[ "$(node -v | cut -c2-3)" -lt 20 ]]; then
  log "Instalando Node.js 22 (NodeSource)"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y -qq nodejs
fi
log "Node $(node -v), npm $(npm -v)"

systemctl enable --now libvirtd mariadb nginx >/dev/null

# --- 2. Reenvio de paquetes --------------------------------------------------
# Sin esto el host no rutea nada entre las VMs y el tunel, y las VMs quedan sin
# salida sin ningun mensaje de error.
log "Habilitando el reenvio de IPv4"
echo 'net.ipv4.ip_forward=1' > /etc/sysctl.d/99-cibercp.conf
sysctl -q -p /etc/sysctl.d/99-cibercp.conf

# --- 3. Base de datos --------------------------------------------------------
DB_NAME="${DB_NAME:-cibercp}"
DB_USER="${DB_USER:-cibercp}"

if mysql -e "USE \`$DB_NAME\`" 2>/dev/null; then
  log "La base '$DB_NAME' ya existe: no se toca"
  DB_PASSWORD="${DB_PASSWORD:-}"
else
  DB_PASSWORD="${DB_PASSWORD:-$(openssl rand -hex 16)}"
  log "Creando la base '$DB_NAME' y el usuario '$DB_USER'"
  mysql <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'127.0.0.1';
FLUSH PRIVILEGES;
SQL
fi

# --- 4. .env -----------------------------------------------------------------
ENV_FILE="$REPO_DIR/backend/.env"
if [[ -f "$ENV_FILE" ]]; then
  log ".env ya existe: no se pisa"
else
  [[ -n "${DB_PASSWORD:-}" ]] || die "La base ya existia pero no se paso DB_PASSWORD. Exportala y volve a correr."
  log "Generando backend/.env"
  # La IP de la LAN se detecta, pero conviene revisarla: en un host con varias
  # placas la primera ruta por defecto puede no ser la que se quiere.
  LAN_IP="$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{print $7; exit}')"
  cp "$REPO_DIR/backend/.env.example" "$ENV_FILE"
  sed -i \
    -e "s|^DB_USER=.*|DB_USER=$DB_USER|" \
    -e "s|^DB_PASSWORD=.*|DB_PASSWORD=$DB_PASSWORD|" \
    -e "s|^DB_NAME=.*|DB_NAME=$DB_NAME|" \
    -e "s|^JWT_SECRET=.*|JWT_SECRET=$(openssl rand -hex 48)|" \
    -e "s|^BIND_ADDR=.*|BIND_ADDR=${LAN_IP:-127.0.0.1}|" \
    "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  warn "Revisa CORS_ORIGINS y BIND_ADDR en $ENV_FILE antes de exponer el panel."
fi

# --- 5. Backend --------------------------------------------------------------
log "Instalando dependencias del backend"
cd "$REPO_DIR/backend"
npm ci --omit=dev --silent 2>/dev/null || npm install --omit=dev --silent

log "Aplicando migraciones"
npx knex migrate:latest

# Los permisos van SIEMPRE, tambien en un upgrade.
#
# Viven en la base (`permissions` / `role_permissions`) pero la fuente de verdad
# es `src/config/rbac.js`, y este seed es lo unico que los sincroniza. Saltearlo
# porque "la base ya tiene roles" hacia que cada permiso nuevo del codigo no
# existiera nunca en produccion: la ruta que lo exige devuelve 403 a TODO el
# mundo, sin un solo error que lo explique y sin diferencia visible entre "no
# tenes permiso" y "el permiso no esta cargado". Paso con `vpc.*`.
#
# Es seguro correrlo siempre: solo agrega lo que falta y no toca usuarios.
log "Sincronizando roles y permisos"
npx knex seed:run --specific=01_roles_permissions.js

# El RESTO de los seeds sigue corriendo solo con la base vacia: son catalogos
# -bridges, planes, plantillas- que alguien pudo haber ajustado a mano desde el
# panel, y reejecutarlos los pisaria con los valores de fabrica.
if [[ "$(mysql -N -B -e "SELECT COUNT(*) FROM \`$DB_NAME\`.roles" 2>/dev/null || echo 0)" == "0" ]]; then
  log "Sembrando datos iniciales"
  npx knex seed:run
else
  log "La base ya tiene roles: se saltean los seeds de catalogo"
fi

# --- 6. Frontend -------------------------------------------------------------
log "Compilando el frontend"
cd "$REPO_DIR/frontend"
npm ci --silent 2>/dev/null || npm install --silent
npm run build
mkdir -p "$FRONTEND_DEST"
# `rsync --delete` y no `cp -a dist/.`, que era lo que habia: los nombres de los
# bundles llevan hash, asi que copiar sin borrar deja para siempre los de CADA
# despliegue anterior. En este host habian quedado 1534 archivos huerfanos y 26 MB
# donde el build ocupa 2,4.
#
# No es solo prolijidad. Un `grep` sobre el directorio servido -la forma obvia de
# verificar que un cambio llego a produccion- da positivo sobre bundles muertos de
# hace meses, asi que la comprobacion miente: dice que el string viejo sigue vivo
# cuando ya nadie lo carga.
#
# Lo que se pierde es que una pestaña abierta contra el index.html anterior
# encuentre sus assets. Es un mal menor y acotado: sin `--delete` la unica salida
# era no borrar nunca, y quien tiene el panel abierto durante un deploy ya se come
# el reinicio del backend.
rsync -a --delete dist/ "$FRONTEND_DEST/"

# --- 7. Directorios de libvirt ----------------------------------------------
log "Preparando los directorios de imagenes"
mkdir -p /var/lib/libvirt/templates /var/lib/libvirt/images/seeds /etc/cibercp

# --- 8. systemd --------------------------------------------------------------
log "Instalando el servicio"
sed "s|/opt/cibercp|$REPO_DIR|g" "$REPO_DIR/deploy/$SERVICE_NAME.service" > "/etc/systemd/system/$SERVICE_NAME.service"
systemctl daemon-reload
systemctl enable --now "$SERVICE_NAME"
sleep 2
systemctl is-active --quiet "$SERVICE_NAME" && log "Backend activo" || die "El backend no arranco: journalctl -u $SERVICE_NAME -n 40"

# --- 9. Que falta ------------------------------------------------------------
cat <<'FIN'

======================================================================
 El panel esta instalado, pero TODAVIA NO FUNCIONA del todo.
 Falta la parte que depende de tu red y que el script no puede adivinar:

  1. El tunel WireGuard (wg0) con las rutas /32 de tus IPs publicas.
  2. Los bridges del host:
       cp deploy/network/interfaces.d-wanip /etc/network/interfaces.d/wanip
       cp deploy/network/interfaces.d-vmlan /etc/network/interfaces.d/vmlan
       ifup wanip && ifup vmlan
  3. La VPN de acceso (wg2), si vas a usar redes cerradas hacia las VMs.
     Ademas del wg2.conf, hace falta el drop-in que la ordena DESPUES de wg0:
       mkdir -p /etc/systemd/system/wg-quick@wg2.service.d
       cp deploy/network/wg-quick@wg2.service.d-orden.conf \
          /etc/systemd/system/wg-quick@wg2.service.d/orden.conf
       systemctl daemon-reload && systemctl enable --now wg-quick@wg2
     Sin ese drop-in, wg2 arranca en paralelo con wg0 y falla en cada reinicio
     con "Invalid prefsrc address": ver README, «VPN de acceso».
  4. Cargar tus IPs publicas al pool:  npm run ips:import  (en backend/)
  5. Los vhosts de nginx (deploy/nginx/*.example) y certbot.
  6. Crear el primer superadministrador:
       cd backend && node scripts/create-admin.js

 Paso a paso, con las verificaciones de cada punto:  docs/instalacion.md
======================================================================

FIN
