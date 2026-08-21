# spice-html5 (vendorizado)

Cliente SPICE del panel. **No editar los archivos de esta carpeta.**

| | |
|---|---|
| Origen | https://github.com/screamo-boop/spice-html5 (fork mantenido del oficial `gitlab.freedesktop.org/spice/spice-html5`) |
| Commit | `bd776ecc84d43a3c8e8b9364cd677c68778413b7` — 2025-08-19 |
| Licencia | **LGPL-3.0** (`COPYING.LESSER`, con la GPL-3.0 de referencia en `COPYING`) |
| Modificaciones | **Ninguna**, salvo el borrado indicado abajo |

## Por qué está acá y no en `package.json`

El paquete `spice-html5` de npm se publicó una sola vez, en febrero de 2019, y se despublicó el mismo
día. No hay dónde instalarlo desde: el upstream se distribuye como código fuente.

## Qué se borró

`thirdparty/browser-es-module-loader/` (1,8 MB). Solo lo usa el HTML de demostración del upstream para
cargar módulos ES en navegadores viejos; ningún archivo de `src/` lo importa. Vite ya resuelve los
módulos.

El resto de `thirdparty/` **sí se usa**: `ticket.js` importa `rsa`, `jsbn` y `rng` para la
autenticación por contraseña de SPICE, y `simulatecursor.js` importa `sha1`.

## Qué obliga la LGPL, y cómo se cumple

1. **Que se pueda reemplazar la biblioteca por otra versión.** Por eso este directorio sale en su
   **propio chunk de Vite, sin minificar y con sourcemap** (ver `vite.config.ts`), en vez de fundido
   dentro del bundle del panel.
2. **Publicar los cambios si se la modifica.** Por eso no se modifica: todo lo que el panel necesita
   encima vive en `features/console/spiceTarget.ts` y `spiceTouch.ts`, que la **envuelven**. Si algún
   día hay que tocar un archivo de acá, se anota en la tabla de arriba y el cambio queda en el
   historial de git, que es público en el repositorio del panel.

## Lo que el panel usa de acá

- `main.js` — `SpiceMainConn`, la conexión y sus canales.
- `playback.js` + `webm.js` — audio **Opus** por MediaSource. Rechaza cualquier otro modo.
- `resize.js` — le pide la resolución al `spice-vdagent` del huésped por el canal del agente.
- `inputs.js` — mouse y teclado; `sendCtrlAltDel` se usa tal cual.
- `code_to_scancode.js` — la tabla `KeyboardEvent.code` → scancode AT, **con los prefijos `0xE0`**.
  El teclado en pantalla del panel trabaja con keysyms de X11, así que `spiceTarget.ts` traduce
  keysym → `code` y deja que esta tabla haga el último tramo. Escribir una tabla de scancodes a mano
  al lado de esta sería tener dos.
