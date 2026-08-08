#!/bin/bash
# ============================================================================
#  Tipea una cadena dentro de una VM por `virsh send-key`.
#
#  Se usa para terminar a mano un build de Windows cuando el disparador
#  automatico (FirstLogonCommands de autounattend.xml) no se ejecuto. Asume
#  distribucion de teclado en-US, que es la que fija el propio autounattend.
#
#  Uso: type-into-vm.sh <dominio> <texto>
#       type-into-vm.sh <dominio> --key KEY_ENTER [KEY_...]
# ============================================================================
set -uo pipefail

DOM="$1"; shift

send() { virsh send-key "$DOM" --codeset linux "$@" >/dev/null 2>&1; }

# Modo tecla cruda: para Enter, Win+R, etc.
if [ "${1:-}" = "--key" ]; then
  shift
  send "$@"
  exit 0
fi

TEXT="$*"

# Mapa caracter -> keycode. Los que necesitan Shift van en SHIFTED.
declare -A PLAIN=(
  [a]=KEY_A [b]=KEY_B [c]=KEY_C [d]=KEY_D [e]=KEY_E [f]=KEY_F [g]=KEY_G
  [h]=KEY_H [i]=KEY_I [j]=KEY_J [k]=KEY_K [l]=KEY_L [m]=KEY_M [n]=KEY_N
  [o]=KEY_O [p]=KEY_P [q]=KEY_Q [r]=KEY_R [s]=KEY_S [t]=KEY_T [u]=KEY_U
  [v]=KEY_V [w]=KEY_W [x]=KEY_X [y]=KEY_Y [z]=KEY_Z
  [1]=KEY_1 [2]=KEY_2 [3]=KEY_3 [4]=KEY_4 [5]=KEY_5
  [6]=KEY_6 [7]=KEY_7 [8]=KEY_8 [9]=KEY_9 [0]=KEY_0
  ['-']=KEY_MINUS ['=']=KEY_EQUAL ['\']=KEY_BACKSLASH [';']=KEY_SEMICOLON
  ["'"]=KEY_APOSTROPHE [',']=KEY_COMMA ['.']=KEY_DOT ['/']=KEY_SLASH
  [' ']=KEY_SPACE ['[']=KEY_LEFTBRACE [']']=KEY_RIGHTBRACE ['`']=KEY_GRAVE
)

declare -A SHIFTED=(
  [A]=KEY_A [B]=KEY_B [C]=KEY_C [D]=KEY_D [E]=KEY_E [F]=KEY_F [G]=KEY_G
  [H]=KEY_H [I]=KEY_I [J]=KEY_J [K]=KEY_K [L]=KEY_L [M]=KEY_M [N]=KEY_N
  [O]=KEY_O [P]=KEY_P [Q]=KEY_Q [R]=KEY_R [S]=KEY_S [T]=KEY_T [U]=KEY_U
  [V]=KEY_V [W]=KEY_W [X]=KEY_X [Y]=KEY_Y [Z]=KEY_Z
  ['!']=KEY_1 ['@']=KEY_2 ['#']=KEY_3 ['$']=KEY_4 ['%']=KEY_5
  ['^']=KEY_6 ['&']=KEY_7 ['*']=KEY_8 ['(']=KEY_9 [')']=KEY_0
  ['_']=KEY_MINUS ['+']=KEY_EQUAL ['|']=KEY_BACKSLASH [':']=KEY_SEMICOLON
  ['"']=KEY_APOSTROPHE ['<']=KEY_COMMA ['>']=KEY_DOT ['?']=KEY_SLASH
  ['{']=KEY_LEFTBRACE ['}']=KEY_RIGHTBRACE ['~']=KEY_GRAVE
)

for (( i=0; i<${#TEXT}; i++ )); do
  ch="${TEXT:$i:1}"
  if [ -n "${PLAIN[$ch]:-}" ]; then
    send "${PLAIN[$ch]}"
  elif [ -n "${SHIFTED[$ch]:-}" ]; then
    send KEY_LEFTSHIFT "${SHIFTED[$ch]}"
  else
    echo "  (caracter sin mapear, omitido: '$ch')" >&2
  fi
  # QEMU descarta pulsaciones si llegan mas rapido de lo que el guest las lee.
  sleep 0.04
done
