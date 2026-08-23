#!/usr/bin/env bash
#
# ============================================================================
#  CIBERCP - Escritorio XFCE sobre Arch Linux, AlmaLinux o Linux Mint.
#
#  Corre UNA vez sobre una VM recien creada desde la imagen cloud de la distro
#  correspondiente, y la deja lista para publicar como plantilla del ciber:
#
#      curl -O .../linux-xfce.sh && sudo bash linux-xfce.sh
#
#  La distro se detecta sola de /etc/os-release. No hay que pasarle nada.
#
#  ------------------------------------------------------------------------
#  POR QUE UN SOLO ARCHIVO PARA TRES DISTROS
#  ------------------------------------------------------------------------
#
#  Porque lo que cambia entre ellas es MENOS de lo que parece. Cambia el gestor
#  de paquetes, los nombres de media docena de paquetes y de donde sale la
#  estetica. Todo lo demas --- el afinado de XFCE, el autologin, los servicios
#  que se apagan, la limpieza --- es identico, y son las tres cuartas partes del
#  archivo. Tres copias de eso serian tres lugares donde arreglar el mismo bug,
#  y la experiencia dice que se arregla en uno.
#
#  Debian tiene el suyo aparte (`debian-xfce.sh`) y no es una inconsistencia:
#  ahi la estetica es la de Kali, que se trae anclando un repositorio ajeno con
#  prioridad 100 y un paquete falso de `equivs`. Eso no se parece a nada de lo
#  que hacen estas tres.
#
#  ------------------------------------------------------------------------
#  CADA UNA SE VE COMO ELLA MISMA
#  ------------------------------------------------------------------------
#
#  Se podria pintar a las tres iguales y seria menos trabajo. Seria tambien
#  ofrecer cuatro sistemas que se ven igual, que es ofrecer uno. Cada una lleva
#  su tema oscuro y su fondo:
#
#      Arch Linux    Arc-Dark + Papirus-Dark, fondo de `archlinux-wallpaper`
#      AlmaLinux     Adwaita-dark + Papirus-Dark, fondo de `almalinux-logos`
#      Linux Mint    Mint-Y-Dark + Mint-Y, que es SU estetica, la de fabrica
#
#  ------------------------------------------------------------------------
#  LO QUE SE APAGA, Y POR QUE NO ES CAPRICHO
#  ------------------------------------------------------------------------
#
#  Lo que se apaga no se apaga para ahorrarle CPU al huesped: se apaga por lo
#  que VIAJA. Esta pantalla se manda por SPICE a traves de un enlace con 170 ms
#  de ida y vuelta, y cada animacion son treinta cuadros de diferencias para
#  mostrar algo que nadie pidio.
#
#  El que mas pesa es el COMPOSITOR de xfwm4: con el prendido, cada sombra y
#  cada transparencia obligan a redibujar regiones enteras que ademas comprimen
#  mal. Apagarlo es, de lejos, lo que mas se nota.
# ============================================================================

set -euo pipefail

paso() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }
aviso() { printf '\033[1;33m    [aviso]\033[0m %s\n' "$*"; }

[ "$(id -u)" = 0 ] || { echo "Hay que correrlo como root." >&2; exit 1; }

# ---------------------------------------------------------------------------
# 0. Quien soy
# ---------------------------------------------------------------------------
. /etc/os-release
case "$ID" in
    arch)                 DISTRO=arch ;;
    almalinux|rocky|rhel|centos) DISTRO=el ;;
    ubuntu|linuxmint)     DISTRO=mint ;;
    *) echo "Este script cubre arch, almalinux y ubuntu/mint. Encontre '$ID'." >&2; exit 1 ;;
esac

# El usuario que crea cloud-init en cada clon, que es el `default_user` de la
# plantilla en el catalogo del panel. Es el que entra solo al escritorio.
case "$DISTRO" in
    arch) USUARIO="${USUARIO:-arch}" ;;
    el)   USUARIO="${USUARIO:-almalinux}" ;;
    mint) USUARIO="${USUARIO:-mint}" ;;
esac

# La rama de Mint que corresponde a esta base de Ubuntu. Mint 22.x es Ubuntu
# 24.04 (noble): 22.1 «xia», 22.2 «zara», 22.3 «zena». Se puede pisar cuando
# salga la siguiente:  MINT_SUITE=zeta ./linux-xfce.sh
MINT_SUITE="${MINT_SUITE:-zena}"

paso "Distro: $PRETTY_NAME  ->  perfil '$DISTRO', usuario '$USUARIO'"

# ---------------------------------------------------------------------------
# 0 bis. Instalar sin que un nombre equivocado se lleve puesto todo lo demas
# ---------------------------------------------------------------------------
#
# Los tres gestores de paquetes ABORTAN LA TRANSACCION ENTERA si uno solo de los
# nombres no existe. Y los nombres cambian entre distros mas de lo que uno
# espera --- `ttf-cantarell` es `cantarell-fonts` en Arch, `mousepad` no esta en
# EPEL 9 ---, asi que basta un nombre viejo para que no se instale NADA de esa
# linea.
#
# Costo un armado entero: en AlmaLinux, la linea que traia `lightdm` traia
# tambien `mousepad`. `mousepad` no existe ahi, dnf aborto, y como la linea
# terminaba en `|| true` el script siguio como si nada. El sintoma aparecio dos
# horas despues, en una captura de pantalla: la VM arrancaba con GDM.
#
# `instalar` filtra a lo que EXISTE y avisa por nombre de lo que no. Un paquete
# que falta se ve en la salida y no se lleva a los otros veinte puestos.
instalar() {
    local disponibles='' faltan='' p
    for p in "$@"; do
        case "$DISTRO" in
            arch) pacman -Si "$p" >/dev/null 2>&1 || pacman -Sg "$p" >/dev/null 2>&1 ;;
            el)   dnf -q list --available "$p" >/dev/null 2>&1 || dnf -q list --installed "$p" >/dev/null 2>&1 ;;
            mint) apt-cache show "$p" >/dev/null 2>&1 ;;
        esac
        if [ $? -eq 0 ]; then disponibles="$disponibles $p"; else faltan="$faltan $p"; fi
    done
    [ -n "$faltan" ] && aviso "no estan en esta distro y se saltean:$faltan"
    [ -n "$disponibles" ] || return 0
    case "$DISTRO" in
        arch) pacman -S --noconfirm --needed $disponibles ;;
        el)   dnf -y --setopt=install_weak_deps=True install $disponibles ;;
        mint) apt-get -y -qq install $disponibles ;;
    esac
}

# ---------------------------------------------------------------------------
# 1. Base al dia y el escritorio
# ---------------------------------------------------------------------------
#
# `--no-install-recommends` (o su equivalente) NO se usa a proposito: en XFCE
# los recomendados son justamente las piezas que hacen que el escritorio se
# sienta completo --- el gestor de archivos con sus complementos, el visor de
# imagenes, el montador de discos ---. Una plantilla de ciber sin visor de
# imagenes es una plantilla que no sirve para lo que la gente hace en un ciber.

case "$DISTRO" in
arch)
    paso 'Actualizando la base (pacman)'
    pacman -Syu --noconfirm --needed

    paso 'Instalando el escritorio'
    # `xfce4` y `xfce4-goodies` son GRUPOS: `--needed` mas `--noconfirm` los
    # instala enteros sin preguntar cual de los miembros se quiere.
    instalar \
        xorg-server xorg-xrandr xorg-xauth xorg-xset \
        xfce4 xfce4-goodies \
        lightdm lightdm-gtk-greeter \
        thunar-archive-plugin gvfs gvfs-mtp gvfs-smb file-roller xarchiver \
        pipewire pipewire-pulse pipewire-audio wireplumber pavucontrol \
        noto-fonts noto-fonts-emoji ttf-fira-code cantarell-fonts \
        papirus-icon-theme materia-gtk-theme archlinux-wallpaper \
        spice-vdagent qemu-guest-agent \
        curl unzip p7zip python sudo polkit
    ;;

el)
    # ------------------------------------------------------------------
    # ALMALINUX 9, NO 10, Y NO ES UNA PREFERENCIA
    # ------------------------------------------------------------------
    #
    # En la familia EL, Xfce no viene de la distro: viene de EPEL. Y **EPEL 10
    # todavia no lo tiene**. Comprobado sobre AlmaLinux 10.2 con EPEL 10
    # habilitado: de todo el escritorio hay exactamente un paquete
    # (`libxfce4util`) y tres de fondos de pantalla de Fedora. `dnf group
    # install xfce` no encuentra el grupo, y pedir los paquetes uno por uno
    # devuelve «No match for argument» para los veinte.
    #
    # EPEL 9 lo tiene completo, y AlmaLinux 9 tiene soporte hasta 2032. Cuando
    # EPEL 10 publique Xfce, esta plantilla se rearma sobre la imagen cloud de
    # 10 sin tocar una linea de este script.
    paso 'Actualizando la base (dnf)'
    dnf -y --setopt=install_weak_deps=True upgrade

    # CRB (antes «PowerTools») trae las dependencias de desarrollo que varios
    # paquetes de EPEL necesitan. Sin habilitarlo, medio Xfce no resuelve.
    paso 'Habilitando EPEL y CRB'
    dnf -y install epel-release dnf-plugins-core
    dnf config-manager --set-enabled crb 2>/dev/null || \
        dnf config-manager --enable crb 2>/dev/null || \
        aviso 'no se pudo habilitar CRB; si falta algun paquete, es por aca'
    dnf -y upgrade

    paso 'Instalando el escritorio'
    dnf -y group install xfce 2>/dev/null || dnf -y group install "Xfce" 2>/dev/null || {
        aviso 'el grupo Xfce no esta; se instalan los paquetes uno por uno'
        instalar xfce4-session xfwm4 xfdesktop xfce4-panel xfce4-settings \
            xfce4-terminal thunar thunar-volman thunar-archive-plugin \
            xfce4-appfinder xfce4-notifyd xfce4-power-manager xfce4-screensaver \
            xfce4-taskmanager xfce4-screenshooter xfce4-pulseaudio-plugin \
            xfconf exo garcon libxfce4ui
    }
    instalar lightdm lightdm-gtk xorg-x11-server-Xorg xorg-x11-xinit \
        xorg-x11-server-utils mousepad ristretto file-roller xarchiver \
        gvfs gvfs-mtp gvfs-smb \
        pipewire pipewire-pulseaudio wireplumber pavucontrol \
        google-noto-sans-fonts google-noto-emoji-color-fonts \
        papirus-icon-theme adwaita-gtk2-theme \
        spice-vdagent qemu-guest-agent \
        curl unzip p7zip python3 sudo polkit
    ;;

mint)
    export DEBIAN_FRONTEND=noninteractive
    export NEEDRESTART_MODE=a

    paso 'Actualizando la base (apt)'
    apt-get update -qq
    apt-get -y -qq full-upgrade

    # ------------------------------------------------------------------
    # LINUX MINT SE ARMA SOBRE UBUNTU, Y ESO NO ES UN ATAJO
    # ------------------------------------------------------------------
    #
    # Mint NO publica imagen cloud: publica ISOs, y sus ISOs se instalan con
    # Ubiquity, que no tiene una automatizacion que se pueda sostener. Lo que
    # SI publica es su repositorio completo.
    #
    # Y Mint *es* eso: Ubuntu LTS mas el repositorio de Mint. `mint-meta-xfce`
    # es literalmente el metapaquete que instala la ISO XFCE --- los temas
    # Mint-Y, los iconos, las X-Apps, el centro de software, el gestor de
    # actualizaciones ---. Instalarlo sobre la imagen cloud de la MISMA base
    # (Ubuntu 24.04, que es la de Mint 22.x) da la misma maquina que instalar
    # la ISO, sin un instalador grafico en el medio.
    #
    # El llavero se baja del pool a mano porque es el huevo y la gallina: el
    # paquete que valida el repositorio vive adentro del repositorio.
    paso "Agregando el repositorio de Linux Mint ($MINT_SUITE)"
    tmp=$(mktemp -d)
    llavero=$(curl -fsSL http://packages.linuxmint.com/pool/main/l/linuxmint-keyring/ \
        | grep -o 'linuxmint-keyring_[0-9.]*_all\.deb' | sort -V | tail -1)
    [ -n "$llavero" ] || { echo "No encontre el llavero de Mint" >&2; exit 1; }
    curl -fsSL -o "$tmp/keyring.deb" "http://packages.linuxmint.com/pool/main/l/linuxmint-keyring/$llavero"
    dpkg -i "$tmp/keyring.deb"
    rm -rf "$tmp"

    cat >/etc/apt/sources.list.d/linuxmint.list <<EOF
deb http://packages.linuxmint.com $MINT_SUITE main upstream import backport
EOF
    apt-get update -qq

    # El kernel de la imagen cloud de Ubuntu esta recortado para servidores
    # virtuales. Lo mismo que pasa en Debian: sin drivers de video, lightdm
    # arranca, se reporta `active (running)` y la pantalla se queda en la
    # consola de texto. El generico si los trae.
    paso 'Cambiando el kernel virtual por el generico (el virtual no trae drivers de video)'
    apt-get -y -qq install linux-generic
    apt-get -y -qq purge 'linux-image-*-kvm' 'linux-image-kvm' 'linux-image-virtual' 2>/dev/null || true
    update-grub >/dev/null 2>&1 || true

    paso 'Instalando Linux Mint XFCE'
    apt-get -y -qq install mint-meta-xfce
    # El editor y la terminal, por nombre y no por metapaquete: `mint-meta-xfce`
    # sobre una imagen cloud deja el escritorio SIN editor de texto y con la
    # terminal solo como alternativa de `exo` --- o sea, sin un `.desktop`
    # propio al que un lanzador pueda apuntar ---. Se vio en la barra: dos
    # lanzadores con el icono generico que no abrian nada.
    instalar xed xfce4-terminal ristretto
    instalar spice-vdagent qemu-guest-agent \
        curl ca-certificates gnupg unzip p7zip-full python3

    # NetworkManager viene con Mint, pero la placa la configura el panel por
    # cloud-init: dos gestores peleando por la misma interfaz es la clase de
    # error que se ve como "a veces no hay internet".
    mkdir -p /etc/NetworkManager/conf.d
    cat >/etc/NetworkManager/conf.d/10-cibercp.conf <<'EOF'
# La interfaz de la VM la configura el panel (cloud-init + linuxNetwork.js).
# NetworkManager esta para el applet, no para mandar.
[keyfile]
unmanaged-devices=interface-name:eth0;interface-name:ens*
[main]
dns=default
EOF

    # ------------------------------------------------------------------
    # Y el usuario se llama `mint`, no `ubuntu`
    # ------------------------------------------------------------------
    #
    # Es cosmetico y vale la pena: una maquina que dice «Linux Mint» en todos
    # lados y te hace entrar como `ubuntu` se delata sola. El usuario de la
    # imagen cloud se renombra, y a cloud-init se le dice como tiene que
    # llamarse el que cree en cada clon --- que es el que de verdad importa,
    # porque el de la plantilla no llega a usarse ---.
    #
    # OJO: `usermod -l` falla con «user ubuntu is currently used by process N»
    # si el usuario tiene UNA sola sesion abierta --- y armar esto por SSH es
    # exactamente eso ---. Por eso el script se corre COMO ROOT y no con `sudo`
    # desde la cuenta que se va a renombrar. Si igual no se puede, no se aborta
    # el armado entero por un nombre: se avisa y sigue.
    if id ubuntu >/dev/null 2>&1 && ! id mint >/dev/null 2>&1; then
        if usermod -l mint -d /home/mint -m ubuntu 2>/dev/null; then
            groupmod -n mint ubuntu 2>/dev/null || true
        else
            aviso 'no se pudo renombrar el usuario ubuntu (¿esta la sesion abierta?); se sigue'
        fi
    fi
    sed -i 's/\bubuntu\b/mint/g' /etc/sudoers.d/90-cloud-init-users 2>/dev/null || true
    mkdir -p /etc/cloud/cloud.cfg.d
    cat >/etc/cloud/cloud.cfg.d/90-cibercp-usuario.cfg <<'EOF'
# El usuario que cloud-init crea en cada clon. Tiene que coincidir con el
# `default_user` de la plantilla en el catalogo del panel y con el
# `autologin-user` de lightdm.
system_info:
  default_user:
    name: mint
    gecos: Linux Mint
EOF
    ;;
esac

# ---------------------------------------------------------------------------
# 2. Brave
# ---------------------------------------------------------------------------
#
# El problema del instalador de Windows --- un metainstalador de Omaha que no
# termina cuando se lo lanza sin sesion interactiva --- no existe en Linux. Lo
# que si cambia es de donde sale el paquete.
paso 'Instalando Brave'
case "$DISTRO" in
mint)
    curl -fsSL -o /usr/share/keyrings/brave-browser-archive-keyring.gpg \
        https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg
    echo 'deb [signed-by=/usr/share/keyrings/brave-browser-archive-keyring.gpg] https://brave-browser-apt-release.s3.brave.com/ stable main' \
        >/etc/apt/sources.list.d/brave-browser-release.list
    apt-get update -qq
    apt-get -y -qq install brave-browser
    BRAVE=/usr/bin/brave-browser
    BRAVE_DESKTOP=brave-browser.desktop
    ;;
el)
    curl -fsSL -o /etc/yum.repos.d/brave-browser.repo \
        https://brave-browser-rpm-release.s3.brave.com/brave-browser.repo
    rpm --import https://brave-browser-rpm-release.s3.brave.com/brave-core.asc 2>/dev/null || true
    dnf -y install brave-browser
    BRAVE=/usr/bin/brave-browser
    BRAVE_DESKTOP=brave-browser.desktop
    ;;
arch)
    # ------------------------------------------------------------------
    # EN ARCH, BRAVE NO ESTA EN LOS REPOSITORIOS OFICIALES
    # ------------------------------------------------------------------
    #
    # Esta en el AUR (`brave-bin`), y el AUR no se puede usar aca: hay que
    # compilar como usuario sin privilegios, con `base-devel` instalado, y el
    # resultado depende de que un tercero mantenga el PKGBUILD.
    #
    # Brave publica en cada release un `linux-amd64.zip` que es el arbol
    # completo del navegador --- el MISMO que va adentro del .deb y del .rpm ---.
    # Se desempaqueta en /opt y se le arma el lanzador a mano, que es
    # exactamente lo que hace el paquete de cualquier distro.
    ver=$(curl -fsSL https://api.github.com/repos/brave/brave-browser/releases/latest \
        | python3 -c 'import json,sys; print(json.load(sys.stdin)["tag_name"].lstrip("v"))')
    [ -n "$ver" ] || { echo "No pude averiguar la version de Brave" >&2; exit 1; }
    paso "  Brave $ver desde el zip oficial"
    tmp=$(mktemp -d)
    curl -fL --retry 3 -o "$tmp/brave.zip" \
        "https://github.com/brave/brave-browser/releases/download/v${ver}/brave-browser-${ver}-linux-amd64.zip"
    rm -rf /opt/brave.com/brave
    mkdir -p /opt/brave.com/brave
    unzip -q "$tmp/brave.zip" -d /opt/brave.com/brave
    rm -rf "$tmp"

    # El sandbox de Chromium necesita su binario con setuid. Es la unica pieza
    # del arbol que el zip no puede traer con permisos, porque un zip no los
    # guarda: sin esto Brave arranca y muere con «SUID sandbox helper binary
    # was found, but is not configured correctly».
    chmod 4755 /opt/brave.com/brave/chrome-sandbox 2>/dev/null || true
    chmod 755  /opt/brave.com/brave/brave

    cat >/usr/bin/brave <<'EOF'
#!/bin/sh
exec /opt/brave.com/brave/brave "$@"
EOF
    chmod 755 /usr/bin/brave
    ln -sf /usr/bin/brave /usr/bin/brave-browser

    # El icono, del propio arbol, para que el lanzador no salga con engranaje.
    for n in 16 32 48 64 128 256; do
        icono="/opt/brave.com/brave/product_logo_${n}.png"
        [ -e "$icono" ] || continue
        install -Dm644 "$icono" "/usr/share/icons/hicolor/${n}x${n}/apps/brave-browser.png"
    done

    cat >/usr/share/applications/brave-browser.desktop <<'EOF'
[Desktop Entry]
Version=1.0
Name=Brave Web Browser
GenericName=Web Browser
Comment=Navegar por internet
Exec=/usr/bin/brave %U
StartupNotify=true
Terminal=false
Icon=brave-browser
Type=Application
Categories=Network;WebBrowser;
MimeType=text/html;text/xml;application/xhtml+xml;x-scheme-handler/http;x-scheme-handler/https;
EOF
    update-desktop-database /usr/share/applications >/dev/null 2>&1 || true
    BRAVE=/usr/bin/brave
    BRAVE_DESKTOP=brave-browser.desktop
    ;;
esac

# El navegador preferido del escritorio. Sin esto, «abrir enlace» en cualquier
# aplicacion cae en el que el sistema traiga por omision --- que en una imagen
# cloud no es ninguno ---.
paso 'Brave como navegador del sistema'
if command -v update-alternatives >/dev/null 2>&1; then
    update-alternatives --set x-www-browser "$BRAVE" >/dev/null 2>&1 || true
    update-alternatives --set gnome-www-browser "$BRAVE" >/dev/null 2>&1 || true
fi
mkdir -p /etc/xdg
cat >/etc/xdg/mimeapps.list <<EOF
[Default Applications]
x-scheme-handler/http=$BRAVE_DESKTOP
x-scheme-handler/https=$BRAVE_DESKTOP
text/html=$BRAVE_DESKTOP
EOF

# Brave sin la primera pantalla de bienvenida ni el pedido de ser el
# predeterminado: en una maquina que dura quince minutos, esos dos dialogos son
# el 100% de lo que la persona ve al abrir el navegador.
for d in /etc/brave/policies/managed /etc/opt/brave/policies/managed /opt/brave.com/brave/policies/managed; do
    mkdir -p "$d"
    cat >"$d/cibercp.json" <<'EOF'
{
  "DefaultBrowserSettingEnabled": false,
  "BraveRewardsDisabled": true,
  "BraveWalletDisabled": true,
  "BraveVPNDisabled": 1,
  "BraveAIChatEnabled": false,
  "MetricsReportingEnabled": false,
  "PasswordManagerEnabled": false,
  "PromotionalTabsEnabled": false,
  "SyncDisabled": true
}
EOF
done

# ---------------------------------------------------------------------------
# 3. XFCE afinado, para TODO usuario nuevo
# ---------------------------------------------------------------------------
#
# Los ajustes van a `/etc/xdg`, que es lo que XFCE lee cuando el usuario todavia
# no tiene su propia copia. No es una eleccion de estilo: en el ciber cada
# sesion es una cuenta recien creada, asi que un ajuste en un `~/` no le sirve a
# nadie.
paso 'Ajustando XFCE para todo usuario nuevo'

#
# ------------------------------------------------------------------------
# DONDE ESCRIBIR, QUE EN UBUNTU Y MINT NO ES /etc/xdg
# ------------------------------------------------------------------------
#
# Ubuntu --- y por lo tanto Mint --- antepone `/etc/xdg/xdg-xfce` a `/etc/xdg`
# en `XDG_CONFIG_DIRS`, y xfconf se queda con el PRIMER archivo que encuentra
# para cada canal. O sea que ahi, escribir en `/etc/xdg/xfce4/...` es escribir
# en un archivo que nadie va a leer.
#
# Costo un rato descubrirlo: el escritorio de Mint arrancaba con el compositor
# PRENDIDO --- que es el ajuste que mas pesa de toda esta lista --- y el archivo
# decia `false`. Se ve preguntandole a la sesion viva con `xfconf-query`, no
# mirando el archivo.
#
# Si el directorio de mayor prioridad existe, se escribe ahi.
XFCONF=/etc/xdg/xfce4/xfconf/xfce-perchannel-xml
for alto in /etc/xdg/xdg-xfce /etc/xdg/xdg-default; do
    [ -d "$alto" ] && { XFCONF="$alto/xfce4/xfconf/xfce-perchannel-xml"; break; }
done
paso "  los ajustes van a $XFCONF"
mkdir -p "$XFCONF"

# Pone una propiedad en un canal de xfconf. Si el archivo no existe lo crea; si
# la propiedad ya esta, le cambia el valor; si no, la agrega.
poner_xfconf() {
    local canal="$1" ruta="$2" tipo="$3" valor="$4"
    CANAL="$canal" RUTA="$ruta" TIPO="$tipo" VALOR="$valor" python3 - "$XFCONF" <<'PY'
import os, sys, xml.etree.ElementTree as ET

base   = sys.argv[1]
canal  = os.environ['CANAL']
ruta   = os.environ['RUTA'].strip('/').split('/')
tipo   = os.environ['TIPO']
valor  = os.environ['VALOR']
archivo = os.path.join(base, canal + '.xml')

if os.path.exists(archivo):
    arbol = ET.parse(archivo); raiz = arbol.getroot()
else:
    raiz = ET.Element('channel', {'name': canal, 'version': '1.0'})
    arbol = ET.ElementTree(raiz)

# Se baja por el arbol creando los nodos intermedios que falten. Un nodo
# intermedio no lleva `type="..."`: xfconf lo trata como rama.
nodo = raiz
for i, parte in enumerate(ruta):
    hijo = None
    for p in nodo.findall('property'):
        if p.get('name') == parte:
            hijo = p; break
    if hijo is None:
        hijo = ET.SubElement(nodo, 'property', {'name': parte})
        if i < len(ruta) - 1:
            hijo.set('type', 'empty')
    nodo = hijo

nodo.set('type', tipo)
nodo.set('value', valor)

ET.indent(arbol, space='  ')
arbol.write(archivo, encoding='UTF-8', xml_declaration=True)
PY
}

# --- EL COMPOSITOR. Es el ajuste que mas se nota de toda esta lista. ---------
#
# Con el prendido, xfwm4 dibuja cada ventana en un buffer aparte y despues las
# compone con sombras y transparencias. En una pantalla local eso lo hace la
# placa de video y es gratis. Aca la pantalla se manda por la red: una sombra
# suave sobre un fondo es un degrade, y un degrade es lo PEOR que le puede pasar
# a un compresor de imagen --- no tiene zonas planas que repetir ---. Ademas cada
# ventana que se mueve invalida la region de abajo.
poner_xfconf xfwm4 /general/use_compositing bool false
poner_xfconf xfwm4 /general/box_move        bool true    # mover por contorno
poner_xfconf xfwm4 /general/box_resize      bool true
poner_xfconf xfwm4 /general/show_frame_shadow bool false
poner_xfconf xfwm4 /general/show_popup_shadow bool false

# Animaciones del escritorio y de los menus, y los sonidos de la interfaz.
poner_xfconf xsettings /Gtk/EnableAnimations bool false
poner_xfconf xsettings /Net/EnableEventSounds int 0
poner_xfconf xsettings /Net/EnableInputFeedbackSounds int 0

# Que no se apague ni se bloquee la pantalla. Una consola contra una pantalla
# apagada es una pantalla negra que no responde, y el usuario cree que se colgo.
poner_xfconf xfce4-screensaver /saver/enabled bool false
poner_xfconf xfce4-screensaver /lock/enabled  bool false
poner_xfconf xfce4-power-manager /xfce4-power-manager/blank-on-ac      int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/dpms-enabled     bool false
poner_xfconf xfce4-power-manager /xfce4-power-manager/dpms-on-ac-sleep int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/dpms-on-ac-off   int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/inactivity-on-ac int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/lock-screen-suspend-hibernate bool false

# La sesion no se guarda al cerrar: la maquina se destruye igual, y lo unico que
# hace guardarla es que el siguiente arranque tarde mas.
poner_xfconf xfce4-session /general/SaveOnExit  bool false
poner_xfconf xfce4-session /general/AutoSave    bool false
poner_xfconf xfce4-session /shutdown/LockScreen bool false
poner_xfconf xfce4-session /splash/Engine       string ""

# El seed de cloud-init viaja como un CD llamado `cidata` y aparecia como un
# icono en el escritorio de cada sesion: es una pieza interna del panel, no algo
# que el usuario tenga que ver ni pueda abrir.
poner_xfconf xfce4-desktop /desktop-icons/file-icons/show-removable bool false

# ---------------------------------------------------------------------------
# 4. La estetica: cada distro se ve como ella misma
# ---------------------------------------------------------------------------
paso 'Tema oscuro y fondo'
case "$DISTRO" in
# `arc-gtk-theme` ya no esta en los repositorios oficiales de Arch --- paso al
# AUR ---, y `ttf-cantarell` se llama `cantarell-fonts`. Los dos nombres se
# comprobaron contra `pacman -Ss` sobre la imagen cloud del dia.
arch) TEMA=Materia-dark  ; ICONOS=Papirus-Dark ;;
el)   TEMA=Adwaita-dark  ; ICONOS=Papirus-Dark ;;
mint) TEMA=Mint-Y-Dark-Aqua ; ICONOS=Mint-Y-Aqua ;;
esac

# Si el tema elegido no quedo instalado, se cae a uno que SIEMPRE esta. Un
# nombre de tema que no existe no da error: GTK usa Adwaita claro, y la
# plantilla sale blanca sin que nada lo diga.
[ -d "/usr/share/themes/$TEMA" ] || { aviso "no esta el tema $TEMA; se usa Adwaita-dark"; TEMA=Adwaita-dark; }
[ -d "/usr/share/icons/$ICONOS" ] || { aviso "no estan los iconos $ICONOS; se usan los del sistema"; ICONOS=Adwaita; }

poner_xfconf xsettings /Net/ThemeName        string "$TEMA"
poner_xfconf xsettings /Net/IconThemeName    string "$ICONOS"
poner_xfconf xsettings /Gtk/FontName         string "Noto Sans 10"
poner_xfconf xsettings /Gtk/MonospaceFontName string "Fira Code 10"
poner_xfconf xsettings /Xft/Antialias        int 1
poner_xfconf xsettings /Xft/HintStyle        string hintslight
poner_xfconf xsettings /Xft/RGBA             string rgb
poner_xfconf xsettings /Net/ThemeName        string "$TEMA"
poner_xfconf xfwm4     /general/theme        string "$TEMA"

# Y que las aplicaciones GTK que preguntan por «prefiere oscuro» --- Brave entre
# ellas --- contesten que si. Sin esto el navegador sale blanco adentro de un
# escritorio negro.
poner_xfconf xsettings /Gtk/ApplicationPreferDarkTheme bool true
mkdir -p /etc/xdg/gtk-3.0
cat >/etc/xdg/gtk-3.0/settings.ini <<EOF
[Settings]
gtk-theme-name=$TEMA
gtk-icon-theme-name=$ICONOS
gtk-application-prefer-dark-theme=1
gtk-enable-animations=0
EOF

# --- El fondo ---------------------------------------------------------------
#
# Se busca uno de la distro y, si no hay, se DIBUJA uno. Un fondo generado no es
# un parche: plano y oscuro es lo que mejor viaja por SPICE --- un degrade suave
# es lo peor que le puede pasar a un compresor de imagen --- y ademas garantiza
# que la plantilla nunca salga con el fondo celeste de fabrica.
#
# SE ELIGE UNO OSCURO A MANO, y no el primero que aparezca. Dos motivos, y el
# segundo no es de gusto: `archlinux-wallpaper` trae de todo, y el primero por
# orden alfabetico es una foto de un lago al atardecer --- clara, llena de
# detalle --- sobre un escritorio oscuro. Ademas una foto con nubes y pasto es
# lo mas caro que se puede mandar por SPICE: no tiene una sola zona plana que el
# compresor pueda repetir, y se retransmite entera cada vez que algo la tapa y
# la destapa. Un fondo oscuro y con pocas formas se ve mejor Y viaja mejor.
#
# Los de AlmaLinux NO estan en la lista, y el nombre engaña: `Alma-dark` es la
# variante del LOGO, no una imagen oscura. Se probo y es un degrade a pantalla
# completa en naranja, amarillo y azul --- justo las dos cosas que no se
# quieren ---. Ahi se usa el generado.
FONDO=''
for cand in \
    /usr/share/backgrounds/archlinux/archwave.png \
    /usr/share/backgrounds/archlinux/geowaves.png \
    /usr/share/backgrounds/archlinux/simple.png \
    /usr/share/backgrounds/linuxmint/default_background.jpg \
    /usr/share/backgrounds/linuxmint/linuxmint.jpg \
    /usr/share/backgrounds/xfce/xfce-cp-dark.svg \
    /usr/share/backgrounds/xfce/xfce-verticals.svg; do
    [ -e "$cand" ] && { FONDO="$cand"; break; }
done

if [ -z "$FONDO" ]; then
    paso '  no hay fondo en la distro: se dibuja uno'
    FONDO=/usr/share/backgrounds/cibercp-oscuro.png
    mkdir -p /usr/share/backgrounds
    FONDO="$FONDO" python3 - <<'FONDOPY'
# Un PNG a mano, sin dependencias: cabecera, un IDAT comprimido con zlib y el
# final. Es la misma tecnica que usa `frontend/scripts/generar-arte.mjs`, y por
# el mismo motivo --- no depender de una biblioteca de imagenes para dibujar
# cuatro rectangulos ---.
import os, struct, zlib

A, L = 1920, 1080
filas = bytearray()
for y in range(L):
    filas.append(0)                     # filtro None
    # Un degrade vertical MUY corto (de #0b0e14 a #131826): lo justo para que
    # no se vea como una pared negra, sin dejar de ser casi plano.
    k = y / (L - 1)
    r = int(0x0b + (0x13 - 0x0b) * k)
    g = int(0x0e + (0x18 - 0x0e) * k)
    b = int(0x14 + (0x26 - 0x14) * k)
    filas += bytes((r, g, b)) * A

def trozo(tipo, datos):
    return (struct.pack('>I', len(datos)) + tipo + datos +
            struct.pack('>I', zlib.crc32(tipo + datos) & 0xffffffff))

png = (b'\x89PNG\r\n\x1a\n' +
       trozo(b'IHDR', struct.pack('>IIBBBBB', A, L, 8, 2, 0, 0, 0)) +
       trozo(b'IDAT', zlib.compress(bytes(filas), 9)) +
       trozo(b'IEND', b''))
open(os.environ['FONDO'], 'wb').write(png)
FONDOPY
fi

paso "  fondo: $FONDO"
# XFCE guarda un fondo POR MONITOR y el nombre del monitor lo pone el servidor
# X: con QXL puede ser `monitorVirtual-1`, `monitor0` o lo que devuelva RANDR
# ese arranque. Escribir solo uno deja los demas con el fondo de fabrica, y cual
# toca es cuestion de suerte.
for m in monitorVirtual-1 monitorVirtual-0 monitor0 monitorQXL-0; do
    poner_xfconf xfce4-desktop "/backdrop/screen0/$m/workspace0/last-image" string "$FONDO"
    poner_xfconf xfce4-desktop "/backdrop/screen0/$m/workspace0/image-style" int 5
    poner_xfconf xfce4-desktop "/backdrop/screen0/$m/workspace0/color-style" int 0
done

# ---------------------------------------------------------------------------
# 5. La barra: lanzadores que apunten a programas que existen
# ---------------------------------------------------------------------------
#
# El panel por omision de XFCE trae lanzadores a los AYUDANTES de exo («cual sea
# el navegador preferido»), que en varias distros no resuelven a nada. Un
# lanzador cuyo destino no existe sale con el icono generico de engranaje y no
# abre nada.
#
# Se escribe un `default.xml` propio, corto y explicito: menu, escritorio,
# navegador, archivos, terminal, tareas, bandeja, reloj y salir. Es una barra de
# ciber, no la de una estacion de trabajo.
#
# Y a diferencia de los ajustes de arriba, esto SI va a `/etc/xdg/xfce4/panel`
# y no al directorio de mayor prioridad. Es a proposito: donde la distro trae su
# propia barra --- Mint la trae, y es la suya de fabrica, abajo, con su menu ---
# la de ella gana y esta no se usa. Una plantilla de Linux Mint que no se ve
# como Linux Mint no sirve para ofrecer Linux Mint. Donde no hay ninguna
# (Arch, AlmaLinux), gana esta.
paso 'La barra'
mkdir -p /etc/xdg/xfce4/panel

# El nombre real del .desktop de la terminal y del gestor de archivos cambia
# entre distros. Se resuelve mirando el disco y no adivinando.
# EL NOMBRE DEL `.desktop` CAMBIA ENTRE DISTROS, y un lanzador que apunta a uno
# que no existe sale con el icono generico de engranaje y no abre nada. Se
# resuelve mirando el disco, y el que no aparece NO SE PONE --- es preferible una
# barra con tres lanzadores a una con cuatro y uno roto ---.
buscar_desktop() {
    for n in "$@"; do
        [ -e "/usr/share/applications/$n" ] && { echo "$n"; return; }
    done
    echo ''
}
TERM_DESKTOP=$(buscar_desktop xfce4-terminal.desktop org.xfce.terminal.desktop xfce4-terminal-emulator.desktop)
FILES_DESKTOP=$(buscar_desktop thunar.desktop org.xfce.thunar.desktop Thunar.desktop nemo.desktop)
EDIT_DESKTOP=$(buscar_desktop org.xfce.mousepad.desktop mousepad.desktop org.x.editor.desktop xed.desktop gedit.desktop)

LANZADORES=''
for d in "$BRAVE_DESKTOP" "$FILES_DESKTOP" "$TERM_DESKTOP" "$EDIT_DESKTOP"; do
    [ -n "$d" ] && LANZADORES="$LANZADORES $d"
done
paso "  lanzadores:$LANZADORES"

# El XML se genera y no se escribe a mano porque la cantidad de lanzadores
# cambia, y con ella los numeros de plugin: la lista `plugin-ids` y las
# propiedades `plugin-N` tienen que coincidir o el panel arranca vacio.
LANZADORES="$LANZADORES" python3 - <<'PANEL'
import os

lanzadores = os.environ['LANZADORES'].split()

# (tipo, propiedades extra en XML)
plugins = [('applicationsmenu', '      <property name="show-button-title" type="bool" value="false"/>\n'),
           ('separator', '      <property name="style" type="uint" value="0"/>\n')]
for d in lanzadores:
    plugins.append(('launcher',
                    '      <property name="items" type="array">\n'
                    '        <value type="string" value="%s"/>\n'
                    '      </property>\n' % d))
plugins += [
    ('separator', '      <property name="style" type="uint" value="0"/>\n'),
    ('tasklist', '      <property name="grouping" type="uint" value="1"/>\n'
                 '      <property name="show-labels" type="bool" value="true"/>\n'),
    ('separator', '      <property name="expand" type="bool" value="true"/>\n'
                  '      <property name="style" type="uint" value="0"/>\n'),
    ('systray', '      <property name="square-icons" type="bool" value="true"/>\n'),
    ('clock', '      <property name="mode" type="uint" value="2"/>\n'
              '      <property name="digital-time-format" type="string" value="%H:%M"/>\n'),
    ('actions', '      <property name="appearance" type="uint" value="0"/>\n'
                '      <property name="items" type="array">\n'
                '        <value type="string" value="+lock-screen"/>\n'
                '        <value type="string" value="+logout"/>\n'
                '        <value type="string" value="+shutdown"/>\n'
                '      </property>\n'),
]

ids = '\n'.join('        <value type="int" value="%d"/>' % (i + 1) for i in range(len(plugins)))
cuerpo = ''.join(
    '    <property name="plugin-%d" type="string" value="%s">\n%s    </property>\n' % (i + 1, tipo, extra)
    for i, (tipo, extra) in enumerate(plugins))

xml = '''<?xml version="1.0" encoding="UTF-8"?>
<channel name="xfce4-panel" version="1.0">
  <property name="configver" type="int" value="2"/>
  <property name="panels" type="array">
    <value type="int" value="1"/>
    <property name="dark-mode" type="bool" value="true"/>
    <property name="panel-1" type="empty">
      <property name="position" type="string" value="p=6;x=0;y=0"/>
      <property name="length" type="uint" value="100"/>
      <property name="position-locked" type="bool" value="true"/>
      <property name="size" type="uint" value="34"/>
      <property name="plugin-ids" type="array">
%s
      </property>
    </property>
  </property>
  <property name="plugins" type="empty">
%s  </property>
</channel>
''' % (ids, cuerpo)

open('/etc/xdg/xfce4/panel/default.xml', 'w', encoding='utf-8').write(xml)
print('    barra con %d elementos' % len(plugins))
PANEL

# El archivo de canal de xfconf del panel NO tiene que existir: si existe,
# aunque sea con una sola propiedad, xfce4-panel lo toma como «este canal ya
# esta configurado» y deja de leer `panel/default.xml`.
rm -f "$XFCONF/xfce4-panel.xml"

# ---------------------------------------------------------------------------
# 6. La pantalla de inicio de sesion, y ENTRAR SOLO
# ---------------------------------------------------------------------------
paso 'Pantalla de inicio de sesion'
mkdir -p /etc/lightdm
cat >/etc/lightdm/lightdm-gtk-greeter.conf <<EOF
[greeter]
theme-name = $TEMA
icon-theme-name = $ICONOS
font-name = Noto Sans 11
background = $FONDO
xft-antialias = true
xft-dpi = 96
xft-hintstyle = slight
xft-rgba = rgb
indicators = ~host;~spacer;~clock;~spacer;~session;~power
clock-format = %H:%M
# Sin protector de pantalla en el saludo: la consola queda mirando esta pantalla
# mientras el usuario decide, y que se ponga negra parece que se colgo.
screensaver-timeout = 0
user-background = false
EOF

# ---------------------------------------------------------------------------
# 6 bis. ENTRAR SOLO. Y no es comodidad: SIN ESTO NO HAY REDIMENSIONADO
# ---------------------------------------------------------------------------
#
# El que hace que la pantalla siga el tamano de la ventana de la consola es
# `spice-vdagent`, que arranca por `/etc/xdg/autostart/spice-vdagent.desktop`.
# Ese autoarranque lo lee una SESION DE ESCRITORIO. El saludo de lightdm no es
# una sesion de escritorio: es el greeter. O sea que sin autologin recien hay
# agente DESPUES de que alguien escriba la contrasena --- y hasta ese momento la
# consola queda clavada en 1024x768 ---.
#
# Y hay una segunda mitad que lo vuelve invisible desde afuera: `spice-vdagentd`
# esta ACTIVADO POR SOCKET, asi que mientras nadie se le conecta
# `systemctl is-active spice-vdagentd` dice `inactive` y parece que faltara
# instalarlo. No falta: no tiene a quien atender.
#
# Ademas, en un ciber la sesion es de UNA persona y la maquina se borra al
# terminar: hacerle escribir una contrasena para entrar a su propia maquina de
# quince minutos es un tramite sin nada del otro lado. Las plantillas de Windows
# ya entran solas. La contrasena sigue siendo la que muestra el panel: es la de
# `sudo` y la de la pantalla de bloqueo.
paso "Entrando solo como ${USUARIO}"
mkdir -p /etc/lightdm/lightdm.conf.d
cat >/etc/lightdm/lightdm.conf.d/60-cibercp-autologin.conf <<EOF
[Seat:*]
autologin-user=${USUARIO}
autologin-user-timeout=0
autologin-session=xfce
user-session=xfce
# Y el agente tambien en el saludo, para el caso de que alguien cierre la
# sesion: sin esto, a partir de ahi la consola vuelve a quedar clavada.
# `spice-vdagent` se va al fondo solo, asi que no traba el arranque del greeter.
greeter-setup-script=/usr/bin/spice-vdagent
EOF

# En Arch y en EL, el autologin de lightdm exige que el usuario este en el grupo
# `autologin`. En Debian y derivadas no hace falta (su PAM solo pide que no sea
# root). Se agrega en todos: donde no hace falta, no molesta.
#
# Y con el van los grupos de un usuario de ESCRITORIO, que una imagen cloud no
# tiene porque el usuario de una imagen cloud nunca ve una pantalla: sonido,
# video, medios extraibles, red. Se agregan los que existan en esta distro ---
# `sudo` es de Debian y `wheel` de EL/Arch, y pedir el que no esta hace fallar
# a `useradd` ---.
GRUPOS='adm sudo wheel autologin audio video plugdev netdev cdrom dialout users'
for g in $GRUPOS; do groupadd -f "$g"; done
if id "$USUARIO" >/dev/null 2>&1; then
    usermod -aG "$(echo $GRUPOS | tr ' ' ',')" "$USUARIO"
else
    aviso "el usuario $USUARIO todavia no existe; cloud-init lo crea en cada clon"
fi

# Y que cloud-init haga lo mismo en cada clon, porque ahi el usuario se crea
# DESPUES de esto. Los grupos tienen que EXISTIR antes: `useradd -G` con un
# grupo que no existe falla, y el sintoma es un clon sin usuario --- o sea, una
# VM a la que nadie puede entrar ---. Por eso el `groupadd -f` de arriba corre
# sobre la plantilla y no solo sobre el clon.
mkdir -p /etc/cloud/cloud.cfg.d
cat >/etc/cloud/cloud.cfg.d/95-cibercp-autologin.cfg <<EOF
# Los grupos del usuario que crea cloud-init. `autologin` es el que lightdm
# exige para entrar sin contrasena; el resto son los de un usuario de
# escritorio, que una imagen cloud no trae.
system_info:
  default_user:
    groups: [$(echo $GRUPOS | sed 's/ /, /g')]
EOF

# ---------------------------------------------------------------------------
# 4 bis. Lo que arranca solo con la sesion y no tiene que arrancar
# ---------------------------------------------------------------------------
#
# Dos familias, y las dos se ven feo en un ciber:
#
#   1. LOS BLOQUEADORES DE PANTALLA (`light-locker`, `xscreensaver`). A los
#      minutos de inactividad tapan el escritorio con una pantalla de
#      contrasena. Adentro de la consola del panel eso es una pantalla negra que
#      no responde, y quien la mira cree que la maquina se colgo. Es EL peor de
#      la lista.
#   2. LOS CARTELES DE BIENVENIDA Y ACTUALIZACION (`mintwelcome`, `mintupdate`,
#      `mintreport`, los consejos de XFCE). En una maquina que dura quince
#      minutos, el dialogo de bienvenida es literalmente lo primero --- y a
#      veces lo unico --- que la persona ve.
#
# Se marcan `Hidden=true` en vez de borrarse: es la forma que define el estandar
# XDG para apagar un autoarranque, y deja el archivo del paquete intacto.
apagar_autostart() {
    local f="/etc/xdg/autostart/$1.desktop"
    [ -e "$f" ] || return 0
    grep -q '^Hidden=true' "$f" || echo 'Hidden=true' >>"$f"
    printf '    sin arrancar %s\n' "$1"
}
paso 'Apagando lo que arranca solo con la sesion y molesta'
for a in light-locker xscreensaver xfce4-screensaver \
         mintwelcome mintupdate mintreport mintdrivers \
         xfce4-tips-autostart snap-userd-autostart print-applet \
         org.gnome.Evolution-alarm-notify geoclue-demo-agent \
         blueman orca-autostart user-dirs-update-gtk; do
    apagar_autostart "$a"
done

# ---------------------------------------------------------------------------
# 6 bis 2. QUE LA PANTALLA SIGA EL TAMANO DE LA VENTANA
# ---------------------------------------------------------------------------
#
# El agente de SPICE no alcanza, y el porque esta escrito entero adentro del
# script. Resumen: en un huesped Linux el pedido del cliente lo atiende el
# dispositivo QXL de QEMU y NO el agente --- se comprobo con el demonio y el
# agente en modo depuracion: ninguno de los dos ve nunca una configuracion de
# monitores, y sin embargo el modo preferido del conector pasa a ser el pedido
# ---. En Windows el driver de QXL aplica ese modo solo; en Linux hay que
# aplicarlo, y XFCE no lo hace.
paso 'La pantalla sigue el tamano de la ventana de la consola'
cat >/usr/local/bin/cibercp-seguir-pantalla <<'SEGUIR'
SEGUIR
chmod 755 /usr/local/bin/cibercp-seguir-pantalla

cat >/etc/xdg/autostart/cibercp-seguir-pantalla.desktop <<'SEGUIRD'
SEGUIRD

# ---------------------------------------------------------------------------
# 6 ter. LA RUTA QUE CLOUD-INIT NO PUEDE ESCRIBIR
# ---------------------------------------------------------------------------
#
# El panel le da a cada VM una direccion /32 con el gateway FUERA de su subred
# --- es lo que fuerza a que todo el trafico pase por el host, donde nftables lo
# filtra ---. Eso se declara con `on-link`, y `on-link` lo entiende netplan y
# nadie mas: al bajar de v2 a v1, `network_state.py` de cloud-init se queda con
# {to, via, metric, mtu, table} y lo descarta en silencio.
#
# Resultado sobre Arch (renderizador `networkd`): el archivo queda con
# `Destination=0.0.0.0/0` y `Gateway=172.21.0.1`, networkd se niega a instalar
# un gateway que no esta en ninguna subred suya, y la VM arranca sin ruta por
# defecto --- sin internet, y ademas sin SSH, porque `sshd` espera a
# `network-online.target` y ese target no llega nunca ---.
#
# ------------------------------------------------------------------------
# POR QUE ACA Y NO EN EL `user-data`
# ------------------------------------------------------------------------
#
# Se probo con `bootcmd`, que seria lo mas general porque no depende de la
# imagen. Se traba, y el log lo dice con todas las letras:
#
#   Network connectivity determined necessary for cloud-init's network stage.
#   Reason: bootcmd found in user data
#
# O sea: por TENER un `bootcmd`, cloud-init espera a `network-online.target`
# antes de correrlo --- y ese target es justamente lo que no llega ---. El
# arreglo esperando a que pase lo que el arreglo tenia que arreglar.
#
# Una unidad ordenada DESPUES de cloud-init-local (que ya escribio la
# configuracion) y ANTES de `network-online.target` corre en el unico momento en
# que sirve. Y no hace nada si ya hay ruta, asi que en Debian, Ubuntu y
# AlmaLinux --- donde la declarativa alcanza --- es una unidad que arranca, mira
# y sale.
paso 'La ruta por defecto, garantizada'
cat >/usr/local/sbin/cibercp-ruta <<'RUTA'
#!/bin/sh
# Si el renderizador de cloud-init no pudo instalar la ruta por defecto ---
# porque el gateway queda fuera de la subred y `on-link` se perdio en el
# camino ---, se instala aca. Ver linux-xfce.sh, seccion 6 ter.
ip -4 route show default | grep -q . && exit 0

# El gateway, de donde sea que lo haya escrito el renderizador de esta distro.
gw=$(sed -n 's/^Gateway=//p' /etc/systemd/network/*.network 2>/dev/null | head -1)
[ -n "$gw" ] || gw=$(sed -n 's/^GATEWAY=//p' /etc/sysconfig/network-scripts/ifcfg-* 2>/dev/null | head -1)
[ -n "$gw" ] || gw=$(sed -n 's/^gateway=//p' /etc/NetworkManager/system-connections/* 2>/dev/null | head -1)
[ -n "$gw" ] || gw=$(sed -n 's/.*via: *\([0-9.]*\).*/\1/p' /etc/netplan/*.yaml 2>/dev/null | head -1)
[ -n "$gw" ] || exit 0

# La direccion puede tardar un instante mas que la unidad. Diez segundos es de
# sobra y no retrasa a nadie cuando ya esta.
i=0
while [ $i -lt 20 ]; do
    dev=$(ip -o -4 addr show scope global 2>/dev/null | head -1 | cut -d' ' -f2)
    [ -n "$dev" ] && break
    i=$((i + 1))
    sleep 0.5
done
[ -n "$dev" ] || exit 0

# La de enlace primero: sin ella el kernel rechaza la default con «Nexthop has
# invalid gateway», porque con una direccion /32 el gateway no es alcanzable.
ip route replace "$gw" dev "$dev" scope link 2>/dev/null
ip route replace default via "$gw" dev "$dev" onlink 2>/dev/null
exit 0
RUTA
chmod 755 /usr/local/sbin/cibercp-ruta

cat >/etc/systemd/system/cibercp-ruta.service <<'EOF'
[Unit]
Description=Ruta por defecto on-link cuando el renderizador de cloud-init no la pudo escribir
# OJO CON LO QUE SE AGREGA ACA. La primera version decia tambien
# `Before=cloud-init.service`, y eso arma un CICLO en Ubuntu y en Mint: ahi
# cloud-init.service esta ordenado antes de NetworkManager --- para que NM lea la
# configuracion que cloud-init acaba de escribir ---, asi que
# ruta->After->NM->After->cloud-init->Before->NM se muerde la cola.
#
# systemd no falla cuando eso pasa: ROMPE el ciclo borrando un trabajo, y elige
# cual. Se llevo puestos `NetworkManager.service` y `cloud-init.service`:
#
#   cibercp-ruta.service: Found ordering cycle on NetworkManager.service/start
#   Job cloud-init.service/start deleted to break ordering cycle
#
# El sintoma no se parece en nada a la causa: la VM arrancaba bien, con red y
# con escritorio, y el usuario NO TENIA CONTRASENA --- porque la etapa de red de
# cloud-init, que es la que corre `set_passwords`, nunca se ejecuto ---.
After=cloud-init-local.service systemd-networkd.service NetworkManager.service
Before=network-online.target
Wants=network.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/cibercp-ruta
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
systemctl enable cibercp-ruta.service >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 7. Servicios: los que tienen que estar, y los que no
# ---------------------------------------------------------------------------
paso 'Servicios'

apagar_unidad() {
    local unidad="$1" motivo="$2"
    if systemctl list-unit-files "$unidad" >/dev/null 2>&1 && \
       systemctl cat "$unidad" >/dev/null 2>&1; then
        systemctl disable "$unidad" >/dev/null 2>&1 || true
        printf '    apagado %-34s (%s)\n' "$unidad" "$motivo"
    fi
}

# ADVERTENCIA PARA EL QUE VENGA A AGREGAR UNO: no se apaga
# `systemd-resolved`. Se probo y rompe el DNS entero --- `/etc/resolv.conf`
# queda apuntando a un socket que ya no atiende, y el sintoma, `Temporary
# failure resolving`, parece un problema de red y no de una unidad apagada ---.
apagar_unidad ModemManager.service  'no hay modems'
apagar_unidad packagekit.service    'gestor de paquetes de fondo'
apagar_unidad bluetooth.service     'no hay bluetooth en una VM'
apagar_unidad cups.service          'no hay impresoras'
apagar_unidad cups.socket           'no hay impresoras'
apagar_unidad avahi-daemon.service  'no se descubre nada en esta red'
apagar_unidad avahi-daemon.socket   'no se descubre nada en esta red'
apagar_unidad apt-daily.timer            'actualiza sola en mitad de una sesion'
apagar_unidad apt-daily-upgrade.timer    'actualiza sola en mitad de una sesion'
apagar_unidad unattended-upgrades.service 'actualiza sola en mitad de una sesion'
apagar_unidad dnf-makecache.timer        'actualiza sola en mitad de una sesion'
apagar_unidad mintupdate-automation-upgrade.timer 'actualiza sola en mitad de una sesion'

# ------------------------------------------------------------------
# EN LA FAMILIA EL, EL AGENTE VIENE CON MEDIA DOCENA DE ORDENES BLOQUEADAS
# ------------------------------------------------------------------
#
# Red Hat empaqueta `qemu-guest-agent` con `BLOCK_RPCS` puesto: `guest-exec`,
# `guest-exec-status` y toda la familia `guest-file-*` llegan DESHABILITADAS.
# Es una decision razonable para un servidor de produccion ajeno y es
# exactamente lo contrario de lo que el panel necesita: sin `guest-exec` no
# puede comprobar que la red quedo puesta, ni aplicar credenciales, ni
# reconciliar nada adentro de la VM (ver `services/guestAgent.js`).
#
# Se descubrio armando esta plantilla: `virsh qemu-agent-command` contestaba
# «Command guest-exec has been disabled: the command is not allowed» y la
# maquina quedaba, para el panel, muda.
if [ "$DISTRO" = el ]; then
    paso 'Desbloqueando las ordenes del qemu-guest-agent'
    # OJO CON EL NOMBRE DE LA VARIABLE: no es `BLOCK_RPCS`. En AlmaLinux 9 el
    # archivo trae `FILTER_RPC_ARGS` con una lista de PERMITIDOS --- larguisima,
    # y sin `guest-exec` ---. Un `sed` sobre `BLOCK_RPCS` no encuentra nada y no
    # falla: deja el agente igual de mudo y a uno creyendo que lo arreglo.
    # Vacia, la variable no filtra nada.
    for f in /etc/sysconfig/qemu-ga /etc/default/qemu-guest-agent; do
        [ -e "$f" ] || continue
        sed -i 's/^FILTER_RPC_ARGS=.*/FILTER_RPC_ARGS=""/' "$f"
        sed -i 's/^BLOCK_RPCS=.*/BLOCK_RPCS=/' "$f"
    done
    mkdir -p /etc/systemd/system/qemu-guest-agent.service.d
    cat >/etc/systemd/system/qemu-guest-agent.service.d/10-cibercp.conf <<'EOF'
# Sin filtro: el panel habla con la VM por aca. Ver el porque arriba, en
# linux-xfce.sh. Va tambien como drop-in por si el archivo de entorno cambia de
# nombre o de formato en una version futura.
[Service]
Environment="FILTER_RPC_ARGS="
Environment="BLOCK_RPCS="
EOF

    # ------------------------------------------------------------------
    # Y SELINUX EN PERMISIVO, QUE ES LA OTRA MITAD DE LO MISMO
    # ------------------------------------------------------------------
    #
    # Destapar `guest-exec` no alcanza: el agente corre en el dominio
    # `qemu_ga_t`, que es de los mas encerrados de la politica. Con SELinux
    # aplicando, todo lo que se le pide vuelve «Access denied» --- se probo:
    # `systemctl status` contesta «Failed to get properties», y hasta `rpm`
    # aparece como «command not found» porque no puede ni recorrer el PATH ---.
    #
    # El panel usa ese canal para lo que no puede hacer desde afuera: confirmar
    # que la red quedo puesta, reconciliarla si no, y verificar las
    # credenciales. Sin el, una VM de AlmaLinux queda muda para el panel.
    #
    # Se deja en PERMISIVO y no apagado: sigue registrando todo lo que habria
    # bloqueado, asi que la informacion no se pierde. Y el contexto lo permite:
    # esta es una maquina de escritorio de quince minutos, detras de NAT, sin
    # puertos publicados, que se borra al terminar la sesion.
    paso 'SELinux en permisivo (el agente del panel no funciona con SELinux aplicando)'
    sed -i 's/^SELINUX=.*/SELINUX=permissive/' /etc/selinux/config 2>/dev/null || true
fi

# Los agentes que SI tienen que estar. `spice-vdagentd` NO se comprueba con
# `is-active` --- esta activado por socket y en una plantilla sin sesion grafica
# siempre dira `inactive` ---.
systemctl enable qemu-guest-agent >/dev/null 2>&1 || \
    systemctl enable qemu-ga      >/dev/null 2>&1 || aviso 'no encontre el qemu-guest-agent'
systemctl enable spice-vdagentd   >/dev/null 2>&1 || true
systemctl enable NetworkManager   >/dev/null 2>&1 || true
systemctl set-default graphical.target >/dev/null 2>&1 || true

# ------------------------------------------------------------------
# EL GESTOR DE PANTALLA SE IMPONE, NO SE «HABILITA»
# ------------------------------------------------------------------
#
# `systemctl enable lightdm` NO alcanza. Quien manda es el enlace
# `/etc/systemd/system/display-manager.service`, y si ya apunta a otro, enable
# no lo toca --- ni avisa ---. En AlmaLinux el grupo Xfce se trae GDM, asi que
# la plantilla arrancaba con la pantalla de inicio de GNOME: fondo gris, sin el
# autologin puesto mas arriba, y pidiendo un nombre de usuario que el cliente no
# sabe. Se vio sacandole una captura a la VM.
paso 'Imponiendo lightdm como gestor de pantalla'
for otro in gdm sddm lxdm slim; do
    systemctl disable "$otro" >/dev/null 2>&1 || true
done
rm -f /etc/systemd/system/display-manager.service
for u in /usr/lib/systemd/system/lightdm.service /lib/systemd/system/lightdm.service; do
    [ -e "$u" ] && { ln -sf "$u" /etc/systemd/system/display-manager.service; break; }
done
systemctl enable lightdm >/dev/null 2>&1 || true
# Y en la familia EL, ademas, el archivo que lee `systemd` para elegirlo.
[ -d /etc/sysconfig ] && echo 'DISPLAYMANAGER=/usr/sbin/lightdm' >/etc/sysconfig/desktop

# GRUB: sin espera y sin la pantalla grafica de arranque. Son cinco segundos de
# menu que nadie va a mirar --- la consola tarda mas que eso en conectarse ---, y
# `plymouth` es una animacion a pantalla completa que viaja entera por SPICE.
paso 'Arranque sin espera y sin animacion'
if [ -e /etc/default/grub ]; then
    sed -i 's/^GRUB_TIMEOUT=.*/GRUB_TIMEOUT=0/'                     /etc/default/grub
    sed -i 's/^#\?GRUB_TIMEOUT_STYLE=.*/GRUB_TIMEOUT_STYLE=hidden/' /etc/default/grub
    grep -q '^GRUB_TIMEOUT_STYLE=' /etc/default/grub || echo 'GRUB_TIMEOUT_STYLE=hidden' >>/etc/default/grub
    if grep -q '^GRUB_CMDLINE_LINUX_DEFAULT=' /etc/default/grub; then
        sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT=.*/GRUB_CMDLINE_LINUX_DEFAULT="quiet"/' /etc/default/grub
    fi
    command -v update-grub    >/dev/null 2>&1 && update-grub >/dev/null 2>&1 || true
    command -v grub-mkconfig  >/dev/null 2>&1 && grub-mkconfig -o /boot/grub/grub.cfg >/dev/null 2>&1 || true
    command -v grub2-mkconfig >/dev/null 2>&1 && grub2-mkconfig -o /boot/grub2/grub.cfg >/dev/null 2>&1 || true
fi

# ---------------------------------------------------------------------------
# 8. Comprobaciones
# ---------------------------------------------------------------------------
#
# Cada una de estas se agrego despues de que su ausencia costara un armado
# entero. No fallan el script: informan, que es lo que sirve cuando uno esta
# mirando la salida antes de publicar.
paso 'Comprobando'
[ -e /etc/xdg/autostart/spice-vdagent.desktop ] || \
    aviso 'no esta el autoarranque de spice-vdagent: la pantalla no va a seguir el tamano de la ventana'
[ -x "$BRAVE" ] || aviso "Brave no quedo en $BRAVE"
[ -e /usr/share/xsessions/xfce.desktop ] || \
    aviso 'no esta /usr/share/xsessions/xfce.desktop: el autologin no va a saber que sesion abrir'
grep -q "autologin-user=${USUARIO}" /etc/lightdm/lightdm.conf.d/60-cibercp-autologin.conf || \
    aviso 'sin autologin no hay sesion, y sin sesion no hay agente (ver 6 bis)'
readlink -f /etc/systemd/system/display-manager.service 2>/dev/null | grep -q lightdm || \
    aviso 'el gestor de pantalla NO es lightdm: el autologin de arriba no se va a aplicar'
if [ "$DISTRO" = el ]; then
    grep -q 'FILTER_RPC_ARGS=""' /etc/sysconfig/qemu-ga 2>/dev/null || \
        aviso 'el qemu-guest-agent sigue filtrando ordenes: el panel no va a poder mirar adentro'
fi
for par in "navegador:$BRAVE_DESKTOP" "terminal:$TERM_DESKTOP" "archivos:$FILES_DESKTOP" "editor:$EDIT_DESKTOP"; do
    nombre=${par%%:*}; d=${par#*:}
    [ -n "$d" ] || aviso "no hay $nombre instalado: la barra queda sin ese lanzador"
done

# ---------------------------------------------------------------------------
# 9. Limpieza
# ---------------------------------------------------------------------------
paso 'Limpiando'
case "$DISTRO" in
arch) pacman -Sc --noconfirm >/dev/null 2>&1 || true ;;
el)   dnf -y clean all >/dev/null 2>&1 || true ;;
mint) apt-get -y -qq autoremove --purge; apt-get -y -qq clean; rm -rf /var/lib/apt/lists/* ;;
esac
find /var/log -type f -exec truncate -s 0 {} \; 2>/dev/null || true

# LA CONFIGURACION DE XFCE DEL USUARIO NO VIAJA EN LA PLANTILLA.
#
# `xfce4-panel` lee `/etc/xdg/xfce4/panel/default.xml` UNA sola vez, resuelve
# cada lanzador y guarda el resultado en el perfil del usuario. A partir de ahi
# manda esa copia y `/etc/xdg` no se vuelve a mirar. Si durante el armado se
# abrio una sesion grafica --- y con el autologin de arriba se abre en cada
# arranque ---, ese perfil ya existe: viaja adentro del qcow2 y cada clon nace
# con la barra que haya quedado, aunque despues se arregle `/etc/xdg`.
#
# Y ANTES SE BAJA LA SESION GRAFICA. Con el autologin puesto, mientras esto
# corre hay una sesion viva y `xfconfd` tiene los canales EN MEMORIA: borrar los
# archivos por debajo no lo apaga, y al salir los vuelve a escribir --- con la
# lista de lanzadores resuelta apuntando a los `.desktop` que este `rm` acaba de
# borrar ---. El resultado es una barra con cuatro iconos genericos que no abren
# nada, que es exactamente el bug que esto venia a evitar. Se vio en una captura
# de AlmaLinux.
paso 'Sacando la configuracion de escritorio que quedo del armado'
systemctl stop lightdm >/dev/null 2>&1 || true
pkill -x xfconfd >/dev/null 2>&1 || true
sleep 1
for h in "/home/$USUARIO" /root; do
    rm -rf "$h/.config/xfce4" "$h/.cache/sessions" "$h/.cache/xfce4" \
           "$h/.local/share/xfce4" "$h/.config/xfce4-session" 2>/dev/null || true
done

# La identidad de la maquina. Si viaja, todos los clones comparten machine-id
# --- y con el, la identidad de DHCP y el journal ---.
paso 'Borrando la identidad de esta maquina'
: > /etc/machine-id
rm -f /var/lib/dbus/machine-id
ln -sf /etc/machine-id /var/lib/dbus/machine-id

# Las llaves de SSH del host: si viajan, todos los clones se presentan con la
# misma. Se borran y una unidad las regenera en el primer arranque.
rm -f /etc/ssh/ssh_host_*
cat >/etc/systemd/system/cibercp-ssh-keys.service <<'EOF'
[Unit]
Description=Regenerar las llaves de SSH del host si no estan
Before=ssh.service sshd.service
ConditionPathExistsGlob=!/etc/ssh/ssh_host_*_key

[Service]
Type=oneshot
ExecStart=/usr/bin/ssh-keygen -A
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
systemctl enable cibercp-ssh-keys.service >/dev/null 2>&1 || true

# Y cloud-init de cero, para que el clon crea que es su primer arranque: sin
# esto no crea el usuario, no pone la contrasena y no escribe la red.
paso 'Dejando cloud-init como recien instalado'
cloud-init clean --logs --seed >/dev/null 2>&1 || cloud-init clean --logs >/dev/null 2>&1 || true
rm -rf /var/lib/cloud/instances /var/lib/cloud/instance
rm -f /etc/netplan/50-cloud-init.yaml 2>/dev/null || true

# El historial y las llaves de quien armo esto.
rm -f /root/.bash_history "/home/$USUARIO/.bash_history" 2>/dev/null || true
rm -f /root/.ssh/authorized_keys 2>/dev/null || true
rm -f "/home/$USUARIO/.ssh/authorized_keys" 2>/dev/null || true

paso 'Listo. Apagar la VM y publicarla como plantilla desde el panel.'
