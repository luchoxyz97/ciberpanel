import { useEffect, useState } from 'react'
import { Box, Stack, Typography } from '@mui/material'
import type { SxProps, Theme } from '@mui/material'
import { usePanelBrand } from '../app/usePanelName'

/**
 * La marca del panel: el isotipo y el nombre, juntos.
 *
 * Existe porque el mismo par de líneas estaba escrito en **cuatro** lugares —la
 * barra de `AppShell`, la de `PublicLayout`, la de `SuspendedPage` y el
 * encabezado de la tarjeta del login—, y este cambio le agrega una imagen a cada
 * uno. Cuatro copias de algo que crece es cómo se termina con un panel que tiene
 * isotipo en tres pantallas y en la cuarta no.
 *
 * ------------------------------------------------------------------------
 * LA IMAGEN ROTA NO SE VE
 * ------------------------------------------------------------------------
 *
 * `logo_url` lo escribe una persona en un campo de texto, así que va a apuntar a
 * la nada tarde o temprano. Cuando eso pasa, la barra queda como estaba antes
 * —solo el nombre— y no con el glifo de imagen rota del navegador.
 *
 * Se resuelve con `onError` y no mirando el código de respuesta, y el motivo es
 * del propio despliegue: el `location /` de nginx termina en
 * `try_files $uri $uri/ /index.html`, así que una ruta muerta del propio sitio
 * devuelve **`index.html` con un 200 y `text/html`**. Es exactamente el fallback
 * de la SPA que ya había roto el favicon. Un chequeo por `fetch` vería ese 200 y
 * concluiría que la imagen existe; el `<img>` falla al DECODIFICAR, y eso sí lo
 * agarra `onError`.
 *
 * El `useEffect` que resetea `roto` cuando cambia la URL no es un detalle: sin
 * él, corregir la dirección en la pantalla de ajustes dejaría el hueco vacío
 * hasta recargar la página, y la vista previa de esa misma pantalla no serviría
 * para nada.
 *
 * ------------------------------------------------------------------------
 * `minWidth: 0`, QUE PARECE DE ADORNO Y NO LO ES
 * ------------------------------------------------------------------------
 *
 * El nombre lleva `noWrap`. Un hijo `noWrap` dentro de una fila flex se niega a
 * achicarse por debajo del ancho de su contenido salvo que se le permita
 * explícitamente con `minWidth: 0`. Sin eso, un `panel_name` largo no se recorta:
 * empuja fuera de la pantalla a lo que tenga al lado —el buscador en `AppShell`,
 * los dos desplegables en la barra pública—, y solo se nota en un teléfono.
 */
export function PanelBrand ({ name, logoUrl, size = 28, variant = 'h6', ocultarNombreEnXs, sx }: {
  /**
   * Pisan lo que devuelve `usePanelBrand()`. Los pasa **solo** la vista previa de
   * la pantalla de ajustes, que tiene que mostrar lo que hay escrito en el
   * formulario y todavía no se guardó.
   */
  name?: string
  logoUrl?: string | null
  /** Alto del isotipo en px. 28 en las barras, más en la vista previa. */
  size?: number
  variant?: 'h5' | 'h6'
  /**
   * Oculta el NOMBRE en pantallas chicas, no el conjunto. Lo usa `AppShell`, que
   * ya lo hacía antes de que existiera este componente para dejarle el ancho al
   * buscador. El isotipo se sigue viendo: es justo para lo que sirve un isotipo.
   */
  ocultarNombreEnXs?: boolean
  sx?: SxProps<Theme>
}) {
  const marca = usePanelBrand()
  const nombre = name ?? marca.name
  // `!== undefined` y no `??`: `null` es un valor con significado —sin ícono— y
  // tiene que poder pisar al de la consulta, cosa que `??` no permitiría.
  const url = logoUrl !== undefined ? logoUrl : marca.logoUrl

  const [roto, setRoto] = useState(false)
  useEffect(() => { setRoto(false) }, [url])

  const conIcono = Boolean(url) && !roto

  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0, ...sx }}>
      {conIcono && (
        <Box
          component="img"
          src={url as string}
          // El nombre accesible sale de ACÁ cuando hay imagen, y no del texto de
          // al lado: ese texto se oculta por CSS en pantallas chicas, y ahí un
          // lector de pantalla se quedaría sin marca. Cuando no hay ícono —o
          // falló— el `aria-hidden` del texto se levanta y el nombre vuelve a ser
          // él. Siempre hay exactamente uno.
          alt={nombre}
          onError={() => setRoto(true)}
          // `maxWidth` acotado: una imagen apaisada no puede empujar al buscador
          // fuera de la barra por más ancha que sea.
          sx={{ height: size, width: 'auto', maxWidth: size * 3, display: 'block', flexShrink: 0 }}
        />
      )}
      <Typography
        variant={variant}
        noWrap
        aria-hidden={conIcono || undefined}
        sx={{
          fontWeight: 400,
          minWidth: 0,
          ...(ocultarNombreEnXs ? { display: { xs: 'none', sm: 'block' } } : null)
        }}
      >
        {nombre}
      </Typography>
    </Stack>
  )
}
