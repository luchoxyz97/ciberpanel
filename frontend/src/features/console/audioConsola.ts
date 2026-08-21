/**
 * Las cuentas del audio de la consola, aparte para poder probarlas.
 *
 * Son dos problemas distintos, los dos del mismo origen: la biblioteca del
 * cliente reproduce el sonido pero no lo ADMINISTRA.
 */

/* -------------------------------------------------------------------------
 * 1. Mantener el audio en el presente
 *
 * El `<audio>` que arma la biblioteca se alimenta de un `MediaSource`, y un
 * `MediaSource` guarda TODO lo que se le fue metiendo desde el principio. Nada
 * lo empuja hacia el final: si el elemento estuvo en pausa un rato -- el
 * navegador bloqueó el autoplay, o el sonido se encendió después de que la VM ya
 * estaba sonando -- al arrancar lo hace desde el segundo cero y queda atrasado
 * justo lo que duró esa pausa. Y no se recupera nunca: reproduce a la misma
 * velocidad a la que llega, así que la distancia queda congelada.
 *
 * La biblioteca trae un ajuste parecido (`playback.js:102`), pero solo actúa
 * cuando lo almacenado tiene un HUECO. Con el buffer continuo, que es el caso
 * normal, no se dispara jamás.
 * ---------------------------------------------------------------------- */

/**
 * Cuánto se tolera ir atrasado, en segundos.
 *
 * Por debajo de esto no se toca nada: saltar por 50 ms se oye como un chasquido
 * y no arregla nada.
 */
export const ATRASO_MAXIMO = 0.35

/** Adónde se salta: un poco antes del final, para no quedarse sin datos al instante. */
export const MARGEN_AL_VIVO = 0.12

/**
 * A qué segundo hay que saltar, o `null` si conviene quedarse donde está.
 *
 * El margen tiene que ser MENOR que el umbral, y no es un detalle de gusto: si
 * fueran iguales, el salto dejaría la reproducción justo en el límite y el
 * `timeupdate` siguiente volvería a saltar. Un bucle de saltos es audio picado.
 */
export function objetivoAlVivo (finDelBuffer: number, actual: number): number | null {
  if (!Number.isFinite(finDelBuffer) || !Number.isFinite(actual)) return null
  if (finDelBuffer - actual <= ATRASO_MAXIMO) return null
  return Math.max(0, finDelBuffer - MARGEN_AL_VIVO)
}

/* -------------------------------------------------------------------------
 * 2. Respetar el volumen del huésped
 *
 * Con `<audio type='spice'/>` QEMU **no aplica el volumen a las muestras**: se
 * lo delega al cliente y le manda los cambios por el canal de reproducción. Por
 * eso el volumen de una aplicación de adentro sí se nota (esa atenúa el sonido
 * antes de entregarlo) y el volumen o el silencio del SISTEMA no: esos viajan
 * como mensaje, y la biblioteca los tiene anotados como «sin implementar»
 * (`playback.js:186` y `:192`), o sea que los lee y los tira.
 *
 * Resultado: silenciar los parlantes adentro de la VM no callaba nada.
 * ---------------------------------------------------------------------- */

/** La escala de SPICE para el volumen: 0 es silencio, 65535 es al máximo. */
const VOLUMEN_MAXIMO = 65535

/**
 * Lee `SpiceMsgPlaybackVolume`: `uint8 canales` y un `uint16` por canal.
 *
 * Se queda con el canal más alto y no con el promedio: el mensaje trae el
 * balance, y en una VM con el balance todo a la izquierda promediar bajaría el
 * volumen a la mitad sin que nadie lo haya pedido.
 */
export function volumenDeMensaje (datos: ArrayBuffer | null | undefined): number | null {
  if (!datos || datos.byteLength < 3) return null
  const dv = new DataView(datos)
  const canales = dv.getUint8(0)
  if (canales < 1 || datos.byteLength < 1 + canales * 2) return null

  let maximo = 0
  for (let i = 0; i < canales; i++) maximo = Math.max(maximo, dv.getUint16(1 + i * 2, true))
  return Math.min(1, maximo / VOLUMEN_MAXIMO)
}

/** Lee `SpiceMsgPlaybackMute`: un `uint8` que vale 0 o 1. */
export function silencioDeMensaje (datos: ArrayBuffer | null | undefined): boolean | null {
  if (!datos || datos.byteLength < 1) return null
  return new DataView(datos).getUint8(0) !== 0
}

/* -------------------------------------------------------------------------
 * 3. Pedir que el huésped nos cuente su volumen
 *
 * El servidor de SPICE **no manda los cambios de volumen a quien no los pide**:
 * `snd_playback_send_volume` y `snd_playback_send_mute` estan condicionados a
 * que el cliente haya anunciado la capacidad SPICE_PLAYBACK_CAP_VOLUME al
 * conectarse. La biblioteca anuncia una sola capacidad en ese canal, OPUS
 * (`spiceconn.js:171`), asi que los mensajes de volumen NUNCA salian del host.
 *
 * O sea que manejarlos no alcanzaba: primero hay que pedirlos.
 * ---------------------------------------------------------------------- */

/** El bit de SPICE_PLAYBACK_CAP_VOLUME dentro de las capacidades del canal. */
const BIT_VOLUMEN = 1 << 1

/**
 * Agrega la capacidad de volumen a las que ya anuncia el canal de reproducción.
 *
 * **No cambia la cantidad de elementos, y eso no es opcional.** El tamaño del
 * mensaje se calcula ANTES de escribirlo y el búfer se reserva con esa medida
 * (`spiceconn.js:193`); un elemento de más lo desborda y la conexión no llega ni
 * a abrirse. Por eso con la lista vacía no se agrega nada: vacía significa que
 * el navegador no puede reproducir audio, y entonces no hay volumen que respetar.
 */
export function conCapacidadDeVolumen (capacidades: number[]): number[] {
  if (!capacidades.length) return capacidades
  const copia = capacidades.slice()
  copia[0] |= BIT_VOLUMEN
  return copia
}
