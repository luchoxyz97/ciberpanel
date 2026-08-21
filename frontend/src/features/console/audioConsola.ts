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

/** A partir de cuánto atraso se acelera un poquito para alcanzar, en segundos. */
export const ACELERAR_DESDE = 0.2

/** A partir de cuánto atraso ya no se alcanza acelerando y hay que saltar. */
export const SALTAR_DESDE = 1

/** Adónde se salta: un poco antes del final, para no quedarse sin datos al instante. */
export const MARGEN_AL_VIVO = 0.12

/**
 * Cuánto más rápido se reproduce mientras se alcanza.
 *
 * Un 5% es del orden de la afinación de un piano viejo: se recupera medio
 * segundo en diez y nadie lo nota. Al 10% ya se escucha como una voz apurada.
 */
export const VELOCIDAD_DE_ALCANCE = 1.05

/**
 * Qué hacer para ponerse al día: acelerar, saltar, o nada.
 *
 * SON DOS REMEDIOS Y NO UNO PORQUE HAY DOS ENFERMEDADES.
 *
 * Un atraso grande viene de una pausa -- el elemento estuvo parado mientras la VM
 * seguía sonando -- y ahí lo único que sirve es saltar: acelerar un 5% tardaría
 * minutos en recuperar medio minuto.
 *
 * Un atraso chico viene de la deriva: el teléfono decodifica un poco más lento de
 * lo que llega y se va quedando. Saltar por eso se oye como un chasquido cada
 * pocos segundos; acelerar un poquito lo recupera sin que se note. Es lo que hace
 * cualquier reproductor de transmisión en vivo.
 *
 * El margen tiene que ser MENOR que el umbral de salto, y no es un detalle de
 * gusto: si fueran iguales, el salto dejaría la reproducción justo en el límite y
 * el siguiente control volvería a saltar. Un bucle de saltos es audio picado.
 */
export function ajusteAlVivo (finDelBuffer: number, actual: number): { saltarA: number | null, velocidad: number } {
  const quieto = { saltarA: null, velocidad: 1 }
  if (!Number.isFinite(finDelBuffer) || !Number.isFinite(actual)) return quieto

  const atraso = finDelBuffer - actual
  if (atraso >= SALTAR_DESDE) return { saltarA: Math.max(0, finDelBuffer - MARGEN_AL_VIVO), velocidad: 1 }
  if (atraso > ACELERAR_DESDE) return { saltarA: null, velocidad: VELOCIDAD_DE_ALCANCE }
  return quieto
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
