'use strict'

const express = require('express')
const avatars = require('../services/avatars')
const { asyncHandler } = require('../utils/http')
const { ApiError } = require('../utils/errors')

/**
 * Sirve las fotos de perfil. **Sin autenticar, a proposito.**
 *
 * ------------------------------------------------------------------------
 * POR QUE ES PUBLICO
 * ------------------------------------------------------------------------
 *
 * Un `<img src="...">` **no manda el header `Authorization`**. Es exactamente el
 * problema que documenta `apiDownload` en el cliente del panel, donde un intento
 * anterior terminaba bajando un archivo con el JSON del 401 adentro.
 *
 * Las tres alternativas y por que no:
 *
 *   - **fetch + `createObjectURL`**: mata el cache HTTP (se rebaja la imagen en
 *     cada montaje), hay que revocar los object URLs a mano, y en la grilla de
 *     usuarios son N descargas por render.
 *   - **data-URL dentro de `/auth/me`**: infla ~40 KB CADA respuesta, y
 *     `/auth/me` se pide en cada carga de pagina y en cada vuelta a la pestaña.
 *   - **URL publica con clave impredecible**: el `<img>` funciona, el navegador
 *     cachea, y una clave de 128 bits no se enumera.
 *
 * Lo que se expone es una imagen que su dueño eligio poner en su perfil, detras
 * de una URL que nadie puede adivinar, y la clave solo se entrega por endpoints
 * autenticados (`/auth/me` y el listado de usuarios).
 */

const router = express.Router()

router.get('/:key', asyncHandler(async (req, res) => {
  const fila = await avatars.porClave(req.params.key)
  if (!fila) throw ApiError.notFound('No existe esa imagen')

  res.set('Content-Type', fila.mime_type)

  // Un año e `immutable`: seguro porque la clave se renueva en cada subida, asi
  // que esta URL nunca va a devolver otra imagen.
  res.set('Cache-Control', 'public, max-age=31536000, immutable')

  // helmet pone `Cross-Origin-Resource-Policy: same-origin` para toda la API, y
  // el panel vive en otro dominio que la API (`vms.` contra `api-vms.`), asi que
  // SIN esta linea el navegador bloquea la imagen y no se ve NUNCA.
  //
  // El detalle malo: solo se reproduce con el frontend servido desde su dominio
  // real. En desarrollo contra la LAN puede no aparecer, y el error de consola
  // habla de CORP sin nombrar la ruta, asi que no se relaciona con nada.
  res.set('Cross-Origin-Resource-Policy', 'cross-origin')

  // Que el navegador no intente adivinar otro tipo a partir del contenido.
  res.set('X-Content-Type-Options', 'nosniff')

  // Express respeta un ETag puesto a mano y contesta 304 solo cuando el cliente
  // manda `If-None-Match`.
  res.set('ETag', `"${req.params.key}"`)

  return res.send(fila.data)
}))

module.exports = router
