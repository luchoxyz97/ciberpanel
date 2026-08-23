#!/usr/bin/env bash
#
# ============================================================================
#  CIBERCP - Debian con escritorio XFCE y la estetica oscura de Kali.
#
#  Corre UNA vez sobre una VM recien creada desde la imagen cloud de Debian, y
#  la deja lista para publicar como plantilla del ciber.
#
#  ------------------------------------------------------------------------
#  POR QUE DEBIAN Y NO KALI
#  ------------------------------------------------------------------------
#
#  Porque lo que se quiere es el ASPECTO, no la distribucion. Kali es Debian con
#  un repositorio propio, un tema, y unas mil herramientas de seguridad que en un
#  ciber no pinta nada --- y que ademas pesan, se actualizan solas y agrandan la
#  imagen que se copia para cada sesion ---.
#
#  Los temas de Kali son paquetes `all` de datos: PNG, SVG, XML y CSS. Se pueden
#  instalar sobre Debian sin traerse nada mas. El repositorio de Kali se agrega
#  ANCLADO en prioridad 100 --- o sea, solo se usa para lo que Debian no tiene ---
#  y se saca al terminar, para que la plantilla no se vaya derivando a Kali con
#  cada `apt upgrade`.
#
#  ------------------------------------------------------------------------
#  LO QUE SE APAGA, Y POR QUE NO ES CAPRICHO
#  ------------------------------------------------------------------------
#
#  Igual que en las plantillas de Windows: lo que se apaga no se apaga para
#  ahorrarle CPU al huesped, se apaga por lo que VIAJA. Esta pantalla se manda
#  por SPICE a traves de un enlace con 170 ms de ida y vuelta, y cada animacion
#  son treinta cuadros de diferencias para mostrar algo que nadie pidio.
#
#  El que mas pesa de todos es el COMPOSITOR de xfwm4: con el prendido, cada
#  sombra y cada transparencia obligan a redibujar regiones enteras que ademas
#  comprimen mal. Apagarlo es, de lejos, lo que mas se nota.
# ============================================================================

set -euo pipefail

paso() { printf '\n\033[1;34m==>\033[0m %s\n' "$*"; }

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a

# El usuario que crea cloud-init en cada clon, que es el `default_user` de la
# plantilla en el catalogo del panel. Es el que entra solo al escritorio.
# Se puede pisar por si alguna vez se arma esta misma plantilla sobre otra base:
#   USUARIO=usuario ./debian-xfce.sh
USUARIO="${USUARIO:-debian}"

# ---------------------------------------------------------------------------
# 1. Base al dia
# ---------------------------------------------------------------------------
paso 'Actualizando la base'
apt-get update -qq
apt-get -y -qq full-upgrade

# ---------------------------------------------------------------------------
# 1 bis. El kernel. SIN ESTO NO HAY ESCRITORIO, Y NO SE VE VENIR
# ---------------------------------------------------------------------------
#
# La imagen cloud de Debian viene con `linux-image-cloud-amd64`, que es un kernel
# RECORTADO a proposito para servidores virtuales: le sacaron, entre otras cosas,
# TODOS los drivers de video. No hay modulo `qxl`, no hay `/dev/dri`, no hay
# `/dev/fb0`.
#
# Y el sintoma no apunta para nada al kernel. Todo se instala bien, `lightdm`
# queda habilitado, arranca y se reporta `active (running)` --- y la pantalla se
# queda en la consola de texto ---. En su log lo ultimo que dice es «Stopping
# Plymouth, no displays replace it» y despues nada: nunca encuentra una pantalla
# que manejar. Se descubrio sacandole una captura a la VM.
#
# El kernel generico si los trae. Se instala primero y se purga el otro despues,
# nunca al reves: purgar el kernel con el que estas corriendo antes de tener el
# reemplazo instalado deja la VM sin arrancar.
paso 'Cambiando el kernel cloud por el generico (el cloud no trae drivers de video)'
apt-get -y -qq install linux-image-amd64
apt-get -y -qq purge 'linux-image-*-cloud-amd64' linux-image-cloud-amd64 2>/dev/null || true
update-grub >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 2. El escritorio
# ---------------------------------------------------------------------------
#
# `--no-install-recommends` NO se usa aca a proposito: en XFCE los recomendados
# son justamente las piezas que hacen que el escritorio se sienta completo
# (montaje automatico de medios, miniaturas, el applet de red). Ahorrar ahi son
# doscientos megas de imagen a cambio de un escritorio al que le faltan cosas.
paso 'Instalando XFCE y el escritorio'
apt-get -y -qq install \
    xfce4 xfce4-goodies xfce4-terminal xfce4-taskmanager xfce4-screenshooter \
    lightdm lightdm-gtk-greeter \
    thunar thunar-archive-plugin thunar-volman gvfs gvfs-backends gvfs-fuse \
    ristretto parole mousepad file-roller galculator \
    network-manager network-manager-gnome \
    dbus-x11 polkitd pkexec mate-polkit xdg-utils \
    fonts-noto fonts-noto-color-emoji fonts-firacode fonts-cantarell \
    gtk2-engines-pixbuf librsvg2-common dconf-cli \
    xserver-xorg-video-qxl \
    pipewire pipewire-pulse pipewire-audio wireplumber pavucontrol \
    spice-vdagent qemu-guest-agent \
    curl ca-certificates gnupg unzip p7zip-full

# NetworkManager se instala por el applet de la bandeja, pero NO se le da la
# placa: la IP de cada clon la escribe el panel por cloud-init, y dos gestores
# peleando por la misma interfaz es la clase de error que se ve como "a veces no
# hay internet". Se le declara `eth0` como no administrada.
paso 'NetworkManager instalado, pero sin tocar la placa que maneja el panel'
mkdir -p /etc/NetworkManager/conf.d
cat >/etc/NetworkManager/conf.d/10-cibercp.conf <<'EOF'
# La interfaz de la VM la configura el panel (cloud-init + linuxNetwork.js).
# NetworkManager esta para el applet, no para mandar.
[keyfile]
unmanaged-devices=interface-name:eth0;interface-name:ens*
[main]
dns=default
EOF

# ---------------------------------------------------------------------------
# 3. Brave
# ---------------------------------------------------------------------------
#
# Desde el repositorio oficial. En Linux si se puede: el problema del
# instalador de Windows --- un metainstalador de Omaha que no termina cuando se
# lo lanza sin sesion interactiva --- no existe aca, es un `.deb` comun.
paso 'Instalando Brave'
curl -fsS https://brave-browser-apt-release.s3.brave.com/brave-browser-archive-keyring.gpg \
    -o /usr/share/keyrings/brave-browser-archive-keyring.gpg
cat >/etc/apt/sources.list.d/brave-browser-release.sources <<'EOF'
Types: deb
URIs: https://brave-browser-apt-release.s3.brave.com/
Suites: stable
Components: main
Architectures: amd64
Signed-By: /usr/share/keyrings/brave-browser-archive-keyring.gpg
EOF
apt-get update -qq
apt-get -y -qq install brave-browser

# ---------------------------------------------------------------------------
# 4. La estetica de Kali
# ---------------------------------------------------------------------------
#
# El anclaje en 100 es lo que hace que esto sea seguro. Con esa prioridad, apt
# usa el repositorio de Kali UNICAMENTE para paquetes que Debian no tiene ---
# los `kali-*` --- y nunca para reemplazar ni actualizar uno de Debian. Sin el
# anclaje, el primer `apt upgrade` convertiria la plantilla en un Kali a medias.
paso 'Agregando el repositorio de Kali, anclado'
curl -fsS https://archive.kali.org/archive-keyring.gpg \
    -o /usr/share/keyrings/kali-archive-keyring.gpg
cat >/etc/apt/sources.list.d/kali.sources <<'EOF'
Types: deb
URIs: https://http.kali.org/kali
Suites: kali-rolling
Components: main
Architectures: amd64
Signed-By: /usr/share/keyrings/kali-archive-keyring.gpg
EOF
cat >/etc/apt/preferences.d/kali-solo-temas <<'EOF'
# Prioridad 100: por debajo de la de un paquete ya instalado (100) y muy por
# debajo de la de Debian (500). Con esto apt saca de Kali solo lo que en Debian
# no existe, y jamas actualiza un paquete de Debian con uno de Kali.
Package: *
Pin: origin http.kali.org
Pin-Priority: 100
EOF

# `--force-overwrite` para UN conflicto concreto y conocido: `/etc/skel/.face`
# --- el avatar por omision del usuario --- lo trae tanto `desktop-base` de
# Debian como `kali-themes`. Son dos distribuciones peleando por el mismo
# archivo, y el que tiene que ganar es el que estamos instalando a proposito.
#
# No se quita `desktop-base` en su lugar porque medio escritorio depende de el;
# sacarlo para resolver un archivo de 4 KB seria desarmar lo que se acaba de
# instalar.
paso 'Instalando los temas de Kali'
apt-get update -qq
apt-get -y -qq -o Dpkg::Options::=--force-overwrite install kali-themes kali-wallpapers-2024

# ---------------------------------------------------------------------------
# `kali-defaults`, reemplazado por uno vacio
# ---------------------------------------------------------------------------
#
# `kali-themes` depende de `kali-defaults`, y ese paquete NO es estetica: son los
# ajustes de sistema de Kali. Instalado sobre Debian hizo dos cosas concretas y
# las dos malas, comprobadas en el primer reinicio:
#
#   1. Le puso a la maquina el hostname `kali`.
#   2. Reescribio /etc/apt/mirrors/debian.list y debian-security.list con
#      `http://http.kali.org/kali`. O sea que el repositorio de DEBIAN pasaba a
#      bajar de Kali, y el siguiente `apt upgrade` habria convertido la plantilla
#      en un Kali a medias --- exactamente lo que el anclaje de arriba venia a
#      evitar, saltandoselo por otro camino ---.
#
# La salida limpia es un paquete vacio con el mismo nombre y una version mas
# alta: satisface la dependencia de `kali-themes`, no trae nada, y no se lo puede
# reemplazar de vuelta por el de verdad porque el repositorio ya no esta.
paso 'Reemplazando kali-defaults por un paquete vacio'
apt-get -y -qq install equivs
TMPEQ="$(mktemp -d)"
cat >"$TMPEQ/kali-defaults.ctl" <<'EOF'
Section: misc
Priority: optional
Standards-Version: 3.9.2
Package: kali-defaults
Version: 9999.0.0
Maintainer: CIBERCP <noreply@localhost>
Architecture: all
Description: sustituto vacio de kali-defaults
 Satisface la dependencia de kali-themes sin traer los ajustes de sistema de
 Kali, que sobre Debian cambian el hostname y reescriben los mirrors de apt.
 El detalle esta en templates/payload/debian-xfce.sh.
EOF
( cd "$TMPEQ" && equivs-build kali-defaults.ctl >/dev/null )
dpkg -i "$TMPEQ"/kali-defaults_9999.0.0_all.deb
rm -rf "$TMPEQ"

# Y se restauran los mirrors de Debian, que kali-defaults ya habia reescrito.
paso 'Restaurando los mirrors de Debian'
echo 'http://deb.debian.org/debian'          > /etc/apt/mirrors/debian.list
echo 'http://deb.debian.org/debian-security' > /etc/apt/mirrors/debian-security.list

# Y se saca el repositorio. Los paquetes quedan instalados; lo que se va es la
# posibilidad de que la plantilla derive sola hacia Kali.
paso 'Quitando el repositorio de Kali (los temas ya estan instalados)'
rm -f /etc/apt/sources.list.d/kali.sources /etc/apt/preferences.d/kali-solo-temas
apt-get update -qq

paso 'Temas disponibles:'
ls /usr/share/themes | sed 's/^/    /'
ls /usr/share/icons  | sed 's/^/    /'

# ---------------------------------------------------------------------------
# 5. Los ajustes de XFCE, para TODO usuario nuevo
# ---------------------------------------------------------------------------
#
# Van en `/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/`, que es de donde XFCE saca
# los valores cuando el usuario todavia no tiene los suyos. Es el equivalente
# exacto de la colmena del usuario predeterminado de Windows, y por el mismo
# motivo: en el ciber cada sesion es una cuenta recien creada, asi que un ajuste
# en un `~/` no le sirve a nadie.
#
# `kali-themes` ya dejo ahi SUS archivos --- con el tema Kali-Dark, los iconos
# Flat-Remix-Blue-Dark y las tipografias ---. Lo de abajo no los reemplaza:
# les agrega o les corrige propiedades sueltas, para no perder nada de lo que
# hace que esto se vea como Kali.
paso 'Ajustando XFCE para todo usuario nuevo'

XFCONF=/etc/xdg/xfce4/xfconf/xfce-perchannel-xml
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
poner_xfconf xfwm4 /general/show_frame_shadow  bool false
poner_xfconf xfwm4 /general/show_popup_shadow  bool false

# Animaciones del escritorio y de los menus.
poner_xfconf xsettings   /Gtk/EnableAnimations  bool false
poner_xfconf xsettings   /Net/EnableEventSounds int  0
poner_xfconf xsettings   /Net/EnableInputFeedbackSounds int 0

# Que no se apague ni se bloquee la pantalla. Una consola contra una pantalla
# apagada es una pantalla negra que no responde, y el usuario cree que se colgo.
poner_xfconf xfce4-screensaver /saver/enabled bool false
poner_xfconf xfce4-screensaver /lock/enabled  bool false
poner_xfconf xfce4-power-manager /xfce4-power-manager/blank-on-ac        int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/dpms-enabled       bool false
poner_xfconf xfce4-power-manager /xfce4-power-manager/dpms-on-ac-sleep   int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/dpms-on-ac-off     int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/inactivity-on-ac   int 0
poner_xfconf xfce4-power-manager /xfce4-power-manager/lock-screen-suspend-hibernate bool false

# La sesion no se guarda al cerrar: la maquina se destruye igual, y lo unico que
# hace guardarla es que el siguiente arranque tarde mas.
poner_xfconf xfce4-session /general/SaveOnExit  bool false
poner_xfconf xfce4-session /general/AutoSave    bool false
poner_xfconf xfce4-session /shutdown/LockScreen bool false
poner_xfconf xfce4-session /splash/Engine       string ""

# El fondo de escritorio de Kali, en todas las pantallas y espacios de trabajo.
# `image-style 5` es «escalado para llenar», que es lo que ya deja `kali-themes`.
# Se elige uno OSCURO a mano y no el que venga primero. El que trae Kali por
# omision (`kali-cubes2`) es azul claro, y sobre un tema oscuro queda al reves de
# lo que se pidio. Ademas, un fondo oscuro y plano viaja mejor por SPICE que uno
# lleno de degrades.
FONDO=''
for cand in /usr/share/backgrounds/kali/kali-metal-dark-16x9.png \
            /usr/share/backgrounds/kali/kali-ferrofluid-16x9.jpg \
            /usr/share/backgrounds/kali/kali-glitch-16x9.jpg; do
    [ -e "$cand" ] && { FONDO="$cand"; break; }
done
if [ -z "$FONDO" ]; then
    FONDO="$(ls /usr/share/backgrounds/kali/*16x9* 2>/dev/null | head -1)"
fi
if [ -n "$FONDO" ] && [ -e "$FONDO" ]; then
    # Todos los `last-image` de una, y no solo los del monitor que uno adivine.
    # XFCE guarda un fondo POR MONITOR y el nombre del monitor lo pone el
    # servidor X: con QXL puede ser `monitorVirtual-1`, `monitor0` o lo que
    # devuelva RANDR ese arranque. Escribir solo uno deja los demas con el fondo
    # celeste que trae Kali, y cual toca es cuestion de suerte.
    FONDO="$FONDO" python3 - <<'FONDOPY'
import os, re
ruta = '/etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml'
fondo = os.environ['FONDO']
texto = open(ruta, encoding='utf-8').read()
texto = re.sub(r'(<property name="last-image" type="string" value=")[^"]*(")',
               lambda m: m.group(1) + fondo + m.group(2), texto)
texto = re.sub(r'(<property name="image-style" type="int" value=")\d+(")',
               lambda m: m.group(1) + '5' + m.group(2), texto)
open(ruta, 'w', encoding='utf-8').write(texto)
FONDOPY
    # Y por si el archivo no traia ninguno para el monitor que toque.
    poner_xfconf xfce4-desktop /backdrop/screen0/monitorVirtual-1/workspace0/last-image  string "$FONDO"
    poner_xfconf xfce4-desktop /backdrop/screen0/monitorVirtual-1/workspace0/image-style int 5
    poner_xfconf xfce4-desktop /backdrop/screen0/monitor0/workspace0/last-image  string "$FONDO"
    poner_xfconf xfce4-desktop /backdrop/screen0/monitor0/workspace0/image-style int 5
    paso "Fondo: $FONDO"
fi

# --- Los iconos del escritorio ----------------------------------------------
# Se ocultan los dispositivos extraibles. El seed de cloud-init viaja como un
# CD llamado `cidata` y aparecia como un icono en el escritorio de cada sesion:
# es una pieza interna del panel, no algo que el usuario tenga que ver ni pueda
# abrir.
poner_xfconf xfce4-desktop /desktop-icons/file-icons/show-removable bool false

# --- El panel ----------------------------------------------------------------
#
# Kali trae un indicador (`genmon`) que muestra la IP de la VPN. Sin VPN escribe
# literalmente «XXX» en la barra, que en una maquina de ciber es un cartel que no
# significa nada para quien lo ve. Se saca el plugin y su numero de la lista.
paso 'Arreglando el panel de Kali para esta maquina'
python3 - <<'PANEL'
# Se edita como TEXTO y no con un parser de XML a proposito: el default.xml de
# Kali trae un `<!---->` --- un comentario vacio --- y eso, para XML, no es bien
# formado: el cuerpo de un comentario no puede contener `--`. xfconf lo lee igual
# porque su parser es tolerante, pero `xml.etree` lo rechaza en la linea 62.
import re

ruta = '/etc/xdg/xfce4/panel/default.xml'
texto = open(ruta, encoding='utf-8').read()

# ---- 1. Fuera el indicador de VPN -----------------------------------------
# `genmon` corre el script de Kali que muestra la IP de la VPN. Sin VPN escribe
# literalmente «XXX» en la barra: un cartel que no significa nada para quien lo
# ve, ocupando lugar en todas las sesiones.
#
# El archivo trae DOS listas de plugins: la que se usa y otra comentada («Light
# panel»). Se corta ahi para tocar solo la primera.
corte = texto.find('<!-- Light panel')
if corte == -1:
    corte = len(texto)
cabeza, cola = texto[:corte], texto[corte:]
cabeza = cabeza.replace('        <value type="int" value="15"/>\n', '', 1)
texto = cabeza + cola
texto = re.sub(r'    <property name="plugin-15"[\s\S]*?\n    </property>\n', '', texto)

# ---- 2. Lanzadores que apunten a programas que existen ---------------------
# Los de Kali apuntan a los AYUDANTES de XFCE («cual sea el navegador
# preferido»), y a herramientas de Kali que aca no estan --- `root-terminal`,
# `kali-pwsh` ---. Un lanzador cuyo destino no existe sale con el icono generico
# de engranaje y no abre nada: en la barra se veian tres engranajes iguales.
reemplazos = {
    'xfce-text-editor.desktop':        'org.xfce.mousepad.desktop',
    'xfce4-web-browser.desktop':       'brave-browser.desktop',
    'xfce4-terminal-emulator.desktop': 'xfce4-terminal.desktop',
}
for viejo, nuevo in reemplazos.items():
    texto = texto.replace('value="%s"' % viejo, 'value="%s"' % nuevo)

for sobra in ('root-terminal.desktop', 'kali-pwsh.desktop'):
    texto = re.sub(r'\s*<value type="string" value="%s"/>' % re.escape(sobra), '', texto)

open(ruta, 'w', encoding='utf-8').write(texto)
print('    panel ajustado')
PANEL

# El archivo de canal de xfconf del panel NO tiene que existir: si existe, aunque
# sea con una sola propiedad, xfce4-panel lo toma como «este canal ya esta
# configurado» y deja de leer `panel/default.xml`, que es donde esta todo el
# aspecto de Kali.
rm -f /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml

# --- Las aplicaciones preferidas ---------------------------------------------
#
# Los identificadores son los de `/usr/share/xfce4/helpers/`, NO los nombres de
# los programas: existe `brave.desktop`, no `brave-browser.desktop`. Con un id
# que XFCE no conoce, el ayudante queda sin resolver y lo que se abre es nada.
paso 'Aplicaciones preferidas'
cat >/etc/xdg/xfce4/helpers.rc <<'HELPERS'
WebBrowser=brave
MailReader=
FileManager=thunar
TerminalEmulator=xfce4-terminal
HELPERS
update-alternatives --set x-www-browser /usr/bin/brave-browser >/dev/null 2>&1 || true
update-alternatives --set gnome-www-browser /usr/bin/brave-browser >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 6. La pantalla de inicio de sesion
# ---------------------------------------------------------------------------
#
# Es lo primero que ve el usuario, asi que tiene que verse igual que el resto.
#
# Va en `/etc/lightdm/lightdm-gtk-greeter.conf` y NO en un archivo de `conf.d/`,
# aunque parezca al reves. El greeter lee primero los `conf.d` y el archivo
# principal AL FINAL, asi que el principal gana: el `99-cibercp.conf` que se
# probo primero quedaba pisado por el `Kali-Light` que trae `kali-themes`, y la
# pantalla de inicio salia clara sobre un escritorio oscuro.
paso 'Pantalla de inicio de sesion'
rm -f /etc/lightdm/lightdm-gtk-greeter.conf.d/99-cibercp.conf
cat >/etc/lightdm/lightdm-gtk-greeter.conf <<EOF
[greeter]
theme-name = Kali-Dark
icon-theme-name = Flat-Remix-Blue-Dark
font-name = Cantarell 11
background = ${FONDO:-#0e1116}
default-user-image = #emblem-kali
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
systemctl enable lightdm
systemctl set-default graphical.target

# ---------------------------------------------------------------------------
# 6 bis. ENTRAR SOLO. Y no es comodidad: SIN ESTO NO HAY REDIMENSIONADO
# ---------------------------------------------------------------------------
#
# Este es el bug que se reporto como «en Debian no funciona el redimensionado
# automatico», y el camino hasta la causa vale mas que el arreglo.
#
# El que hace que la pantalla siga el tamano de la ventana de la consola es
# `spice-vdagent`, que arranca por `/etc/xdg/autostart/spice-vdagent.desktop`.
# Ese autoarranque lo lee una SESION DE ESCRITORIO. El saludo de lightdm no es
# una sesion de escritorio: es el greeter. O sea que recién existia agente
# **despues** de que alguien escribiera la contrasena --- y hasta ese momento la
# consola quedaba clavada en 1024x768 ---.
#
# Y hay una segunda mitad que lo hace invisible desde afuera: `spice-vdagentd`
# --- el demonio --- esta ACTIVADO POR SOCKET (ver su unidad: `Requires=
# spice-vdagentd.socket`, y una regla de udev que levanta el socket cuando
# aparece /dev/virtio-ports/com.redhat.spice.0). Como nadie se conecta a ese
# socket hasta que corre el agente de sesion, `systemctl is-active
# spice-vdagentd` dice `inactive` y parece que faltara instalarlo. No falta: no
# tiene a quien atender.
#
# Se comprobo sobre un clon: con el greeter en pantalla no hay proceso
# `spice-vdagent`; lanzandolo a mano sobre `:0`, el demonio se activa solo y
# `xrandr` acepta cualquier modo --- incluso uno inventado con `--newmode` ---.
# La maquina siempre pudo cambiar de resolucion; lo que faltaba era quien se lo
# pidiera.
#
# Ademas, en un ciber la sesion es de UNA persona y la maquina se borra al
# terminar: hacerle escribir una contrasena para entrar a su propia maquina de
# quince minutos es un tramite sin nada del otro lado. Las plantillas de Windows
# ya entran solas (ver el `<AutoLogon>` de `make-unattend.sh`), asi que esto
# ademas empareja las dos familias.
#
# La contrasena sigue existiendo y sigue siendo la que muestra el panel: es la
# de `sudo` y la de la pantalla de bloqueo.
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

# `pam_succeed_if.so user != root` es lo unico que exige Debian para el
# autologin (ver /etc/pam.d/lightdm-autologin): no hace falta ningun grupo
# `autologin` ni `nopasswdlogin`. Se comprueba igual, porque si esa linea
# cambiara, el sintoma seria que la VM se queda en el saludo y nadie lo
# relacionaria con este archivo.
grep -q 'pam_permit' /etc/pam.d/lightdm-autologin || \
    echo '    ADVERTENCIA: /etc/pam.d/lightdm-autologin no permite entrar sin clave'

# ---------------------------------------------------------------------------
# Los restos de Kali que NO son estetica
# ---------------------------------------------------------------------------
#
# `kali-themes` no trae solo temas: arrastra unos cuantos archivos de sistema que
# sobre Debian hacen cosas que nadie pidio. El peor de todos, y el que costo
# encontrar porque solo se ve EN UN CLON:
#
#   /etc/cloud/cloud.cfg.d/20_kali.cfg
#
# Le dice a cloud-init que el hostname es `kali`, que el usuario por omision se
# llama `kali` y usa `/bin/zsh` --- que no esta instalado ---, y sobre todo que
# los mirrors de apt son `http://http.kali.org/kali`. cloud-init corre en el
# PRIMER ARRANQUE DE CADA CLON y reescribe `/etc/apt/mirrors/*.list` desde ahi.
#
# O sea: se puede dejar la plantilla con los mirrors de Debian perfectos, y aun
# asi cada maquina que salga de ella va a bajar paquetes de Kali. Se descubrio
# comparando la plantilla contra un clon recien creado.
#
# Se borran a secas y no con `dpkg-divert` porque el repositorio de Kali ya no
# esta: no hay actualizacion que los pueda volver a poner.
paso 'Sacando los restos de Kali que no son estetica'
for resto in \
    /etc/cloud/cloud.cfg.d/20_kali.cfg \
    /etc/apt/apt.conf.d/50kali \
    /etc/skel/.config/autostart/fix-old-genmon-config.desktop \
    /etc/skel/.config/xfce4/panel/genmon-15.rc ; do
    [ -e "$resto" ] && { rm -f "$resto"; echo "    quitado $resto"; }
done

# Y se dejan escritos los mirrors de Debian DESPUES de haber sacado el archivo de
# cloud-init, no antes: si no, el orden hace que no sirva de nada.
echo 'http://deb.debian.org/debian'          > /etc/apt/mirrors/debian.list
echo 'http://deb.debian.org/debian-security' > /etc/apt/mirrors/debian-security.list

# ---------------------------------------------------------------------------
# 7. Lo que consume y no aporta
# ---------------------------------------------------------------------------
#
# Mismo criterio que en las plantillas de Windows: esta maquina vive lo que dura
# una sesion y despues se destruye. Todo lo que sirve para mantener un sistema en
# el tiempo --- actualizar, indexar, reportar --- aca es puro consumo, y compite
# por CPU y por red justo con lo que el usuario esta haciendo.
paso 'Apagando lo que no aporta en una maquina de quince minutos'

apagar_unidad() {
    local u="$1" motivo="$2"
    if systemctl list-unit-files "$u" >/dev/null 2>&1 && systemctl cat "$u" >/dev/null 2>&1; then
        systemctl disable --now "$u" >/dev/null 2>&1 || true
        systemctl mask "$u" >/dev/null 2>&1 || true
        printf '    %-32s %s\n' "$u" "$motivo"
    fi
}

apagar_unidad apt-daily.timer          'busca actualizaciones en segundo plano'
apagar_unidad apt-daily-upgrade.timer  'las instala en segundo plano'
apagar_unidad unattended-upgrades.service 'lo mismo, por otro camino'
apagar_unidad man-db.timer             'reindexa las paginas de manual'
apagar_unidad e2scrub_all.timer        'revisa el sistema de archivos'
apagar_unidad fstrim.timer             'el descarte ya lo hace el disco virtio con discard=unmap'
# systemd-resolved NO se apaga. Se probo, y rompio el DNS entero: en la imagen
# cloud `/etc/resolv.conf` es un symlink a su stub, asi que apagarlo deja el
# archivo colgando y ninguna resolucion funciona --- y el sintoma, `Temporary
# failure resolving`, parece un problema de red y no de una unidad apagada.
apagar_unidad ModemManager.service     'no hay modems'
apagar_unidad packagekit.service       'gestor de paquetes de fondo'

# Los agentes que SI tienen que estar.
systemctl enable qemu-guest-agent  >/dev/null 2>&1 || true
systemctl enable spice-vdagentd    >/dev/null 2>&1 || true

# GRUB: sin espera y sin la pantalla grafica de arranque. Son cinco segundos de
# menu que nadie va a mirar --- la consola tarda mas que eso en conectarse ---, y
# `plymouth` es una animacion a pantalla completa que viaja entera por SPICE.
paso 'Arranque sin espera y sin animacion'
sed -i 's/^GRUB_TIMEOUT=.*/GRUB_TIMEOUT=0/'                     /etc/default/grub
sed -i 's/^#\?GRUB_TIMEOUT_STYLE=.*/GRUB_TIMEOUT_STYLE=hidden/' /etc/default/grub
if grep -q '^GRUB_CMDLINE_LINUX_DEFAULT=' /etc/default/grub; then
    sed -i 's/^GRUB_CMDLINE_LINUX_DEFAULT=.*/GRUB_CMDLINE_LINUX_DEFAULT="quiet"/' /etc/default/grub
fi
update-grub >/dev/null 2>&1 || true

# ---------------------------------------------------------------------------
# 8. Que la consola del panel funcione entera
# ---------------------------------------------------------------------------
#
# `spice-vdagent` es lo que hace que el escritorio SIGA EL TAMANO de la ventana
# de la consola y que el portapapeles cruce. El paquete deja su `.desktop` de
# autoarranque en `/etc/xdg/autostart`, asi que arranca solo con cualquier
# sesion; esto es la comprobacion de que ahi esta.
# EL AGENTE NO ALCANZA, Y ESTE ES EL OTRO MEDIO ARREGLO.
#
# El porque esta escrito entero adentro del script. Resumen: en un huesped Linux
# el pedido de resolucion del cliente lo atiende el dispositivo QXL de QEMU y NO
# el agente --- se comprobo con  y el agente de sesion en
# depuracion: ninguno de los dos ve jamas una configuracion de monitores, y sin
# embargo el modo PREFERIDO del conector pasa a ser exactamente el pedido ---.
# En Windows el driver de QXL lo aplica solo; en Linux aplicarlo es tarea del
# escritorio, y XFCE no escucha ese evento. El modo queda ofrecido y nadie lo
# toma.
paso 'La pantalla sigue el tamano de la ventana de la consola'
cat >/usr/local/bin/cibercp-seguir-pantalla <<'SEGUIR'
SEGUIR
chmod 755 /usr/local/bin/cibercp-seguir-pantalla

cat >/etc/xdg/autostart/cibercp-seguir-pantalla.desktop <<'SEGUIRD'
SEGUIRD

paso 'Comprobando el agente de escritorio de SPICE'
ls -l /etc/xdg/autostart/spice-vdagent.desktop >/dev/null 2>&1 || \
    echo '    ADVERTENCIA: no esta el autoarranque de spice-vdagent'
grep -q "autologin-user=${USUARIO}" /etc/lightdm/lightdm.conf.d/60-cibercp-autologin.conf 2>/dev/null || \
    echo '    ADVERTENCIA: sin autologin no hay sesion, y sin sesion no hay agente (ver 6 bis)'

# NO se comprueba `systemctl is-active spice-vdagentd`, y decirlo evita que
# alguien lo agregue: el demonio esta activado por socket y en una plantilla que
# todavia no tiene sesion grafica SIEMPRE dice `inactive`. Esa comprobacion
# fallaria siempre y no significaria nada.

# ---------------------------------------------------------------------------
# 9. Limpieza
# ---------------------------------------------------------------------------
paso 'Limpiando'
apt-get -y -qq autoremove --purge
apt-get -y -qq clean
rm -rf /var/lib/apt/lists/*
rm -rf /var/cache/apt/archives/*.deb
find /var/log -type f -exec truncate -s 0 {} \; 2>/dev/null || true

# ---------------------------------------------------------------------------
# 9 bis. LA CONFIGURACION DE XFCE DEL USUARIO NO VIAJA EN LA PLANTILLA
# ---------------------------------------------------------------------------
#
# Es el otro bug que se vio en la primera plantilla: en la barra habia TRES
# ENGRANAJES en vez del editor, Brave y la terminal.
#
# La causa no estaba en `/etc/xdg`, que estaba bien. Estaba en el HOME. Si en
# algun momento del armado se abre una sesion grafica --- y con el autologin de
# mas arriba se abre en cada arranque ---, `xfce4-panel` lee `/etc/xdg/xfce4/
# panel/default.xml` UNA sola vez, resuelve cada lanzador y guarda el resultado
# en `~/.config/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml`. A partir de
# ahi manda esa copia y `/etc/xdg` no se vuelve a mirar.
#
# La primera vez que eso paso, los lanzadores todavia eran los de Kali
# (`xfce4-web-browser.desktop`, `root-terminal.desktop`, `kali-pwsh.desktop`),
# que aca no existen. El panel no los pudo resolver, los borro, y guardo tres
# listas VACIAS --- que es exactamente lo que se ve como un engranaje ---. Arreglar
# `/etc/xdg` despues no cambiaba nada, porque ese archivo ya no se leia. Y como
# el HOME viaja adentro del qcow2, cada clon nacia con la barra rota.
#
# Se borra entero: la plantilla no tiene que llevar el estado de XFCE de nadie.
# Cada clon lo regenera de `/etc/xdg` en su primer arranque, que es de donde
# tiene que salir.
paso 'Sacando la configuracion de escritorio que quedo del armado'
rm -rf /home/${USUARIO}/.config/xfce4 /home/${USUARIO}/.cache/sessions \
       /home/${USUARIO}/.cache/xfce4 /home/${USUARIO}/.local/share/xfce4 \
       /root/.config/xfce4 /root/.cache/sessions
rm -f /root/.bash_history /home/*/.bash_history

# La configuracion de escritorio que haya quedado en el home del usuario. XFCE
# copia los valores de `/etc/xdg` al home LA PRIMERA VEZ que alguien inicia
# sesion, y a partir de ahi manda la copia: si esa copia viaja en la plantilla,
# los ajustes de aca no le llegan a nadie y ademas se clona la sesion de la
# maquina en la que se armo la imagen --- ventanas, historial, todo ---.
for h in /home/*; do
    [ -d "$h" ] || continue
    rm -rf "$h/.config" "$h/.cache" "$h/.local/share/xfce4" "$h/.local/share/Trash" \
           "$h/.gtkrc-2.0" "$h/.Xauthority" "$h/.xsession-errors"* "$h/.gnupg" \
           "$h/.config/BraveSoftware" 2>/dev/null || true
done

# `cloud-init clean` borra el estado de la corrida de ESTA VM. Sin esto, el clon
# se cree ya inicializado y no aplica su propia IP ni su propia contrasena: la
# plantilla saldria dando maquinas con los datos de la maquina en la que se armo.
paso 'Reseteando cloud-init'
cloud-init clean --logs --seed 2>/dev/null || cloud-init clean --logs

# Las claves de host de SSH: si viajan en la plantilla, TODOS los clones comparten
# la misma identidad y cualquiera puede hacerse pasar por cualquier otro.
rm -f /etc/ssh/ssh_host_*
cat >/etc/systemd/system/regenerar-claves-ssh.service <<'EOF'
[Unit]
Description=Regenerar las claves de host de SSH si faltan
Before=ssh.service
ConditionPathExistsGlob=!/etc/ssh/ssh_host_*_key

[Service]
Type=oneshot
ExecStart=/usr/bin/ssh-keygen -A
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
EOF
systemctl enable regenerar-claves-ssh.service

# La identidad de la maquina. Si viaja, todos los clones comparten machine-id ---
# y con el, la semilla de varios generadores y el nombre que ven los servicios de
# red --. Vacio y no borrado: systemd lo regenera al arrancar solo si el archivo
# existe y esta vacio.
: > /etc/machine-id
rm -f /var/lib/dbus/machine-id

paso 'Listo. La VM se puede apagar y publicar como plantilla.'
