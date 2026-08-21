'use strict'

/**
 * Lo que hay que hacer ANTES del primer `await` al recibir un WebSocket de
 * consola.
 *
 * ------------------------------------------------------------------------
 * EL PROBLEMA
 * ------------------------------------------------------------------------
 *
 * `ws` emite los mensajes a medida que llegan, y los que llegan SIN OYENTE se
 * pierden: no se encolan.
 *
 * Del lado del panel, atender una consola arranca con trabajo asincronico --
 * consultar la fila en la base y correr `virsh dumpxml` para averiguar el puerto
 * o el pty --, que son cientos de milisegundos. Cualquier cosa que el cliente
 * mande en ese rato desaparece.
 *
 * Y los dos clientes mandan algo apenas abren:
 *
 *   - La consola grafica manda su cabecera de enlace: en SPICE **habla primero
 *     el cliente**. Perderla deja al servidor esperandola para siempre, y lo que
 *     se ve es un WebSocket que abre bien, no da ningun error, y del que no
 *     vuelve jamas un solo byte. Medido el 2026-08-21: contra el puerto por TCP
 *     directo el servidor contestaba su cabecera; a traves del proxy, nada.
 *   - La consola de texto manda un Enter, para que el getty redibuje el prompt.
 *     Perderlo deja la pantalla en blanco hasta que el usuario toque una tecla,
 *     que es exactamente el sintoma que ese Enter venia a evitar.
 *
 * ------------------------------------------------------------------------
 * LA SOLUCION
 * ------------------------------------------------------------------------
 *
 * Acumular desde el instante cero y volcar en cuanto hay a donde escribir. Es
 * poco codigo y va aparte porque **el orden es el que importa**: quien lo use
 * tiene que llamarlo antes de cualquier `await`, y eso se sostiene mejor con una
 * funcion que se llama asi que con un comentario adentro de cada proxy.
 */
function acumularDesdeYa (ws) {
  const pendientes = []
  const acumular = (data) => pendientes.push(data)
  ws.on('message', acumular)

  /**
   * @param {(data: unknown) => void} escribir a donde va lo acumulado
   */
  return function volcar (escribir) {
    ws.off('message', acumular)
    for (const data of pendientes) escribir(data)
    pendientes.length = 0
  }
}

module.exports = { acumularDesdeYa }
