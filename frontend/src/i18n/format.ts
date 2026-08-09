import { useI18nStore } from './store'
import { toBcp47, type Locale } from './locale'
import { DECIMALES_CREDITO } from '../shared/format'

/**
 * Fechas y números por idioma.
 *
 * Los formateadores se memoizan en un `Map`: construir un `Intl.NumberFormat`
 * no es gratis y una grilla de cincuenta filas con tres columnas de montos lo
 * haría ciento cincuenta veces por render.
 *
 * ------------------------------------------------------------------------
 * DOS TRAMPAS QUE HAY QUE CONOCER
 * ------------------------------------------------------------------------
 *
 * 1. **Nada de `style: 'currency'`.** `billing_settings.currency` es una
 *    etiqueta libre que elige el superadmin —el valor real hoy es "créditos"— y
 *    no un código ISO 4217. `Intl` tira `RangeError` con cualquier cosa que no
 *    sea un código de tres letras válido. Se formatea como decimal y la etiqueta
 *    va al lado, que es lo que el panel ya hace.
 *
 * 2. **Los campos de formulario NO se formatean nunca.** `1.234,56` dentro de un
 *    `TextField` de precio hace que `Number(e.target.value)` devuelva `NaN`, y
 *    el precio se guarda vacío sin que nada avise. Formatear es para mostrar.
 */

const cacheNumero = new Map<string, Intl.NumberFormat>()
const cacheFecha = new Map<string, Intl.DateTimeFormat>()
const cacheRelativo = new Map<string, Intl.RelativeTimeFormat>()

function numFmt (locale: Locale, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const clave = `${locale}:${JSON.stringify(opts)}`
  let f = cacheNumero.get(clave)
  if (!f) { f = new Intl.NumberFormat(toBcp47(locale), opts); cacheNumero.set(clave, f) }
  return f
}

function fechaFmt (locale: Locale, opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const clave = `${locale}:${JSON.stringify(opts)}`
  let f = cacheFecha.get(clave)
  if (!f) { f = new Intl.DateTimeFormat(toBcp47(locale), opts); cacheFecha.set(clave, f) }
  return f
}

function relFmt (locale: Locale): Intl.RelativeTimeFormat {
  let f = cacheRelativo.get(locale)
  if (!f) { f = new Intl.RelativeTimeFormat(toBcp47(locale), { numeric: 'auto' }); cacheRelativo.set(locale, f) }
  return f
}

export function formatearFecha (iso: string | null | undefined, locale: Locale): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return fechaFmt(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(d)
}

export function formatearFechaCorta (iso: string | null | undefined, locale: Locale): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return fechaFmt(locale, { dateStyle: 'short' }).format(d)
}

/**
 * "hace 3 minutos", "in 2 days". Reemplaza el armado a mano que había, incluido
 * el plural manual (`día${n === 1 ? '' : 's'}`), que en inglés no funcionaba.
 */
export function formatearRelativo (iso: string | number | null | undefined, locale: Locale): string {
  if (iso === null || iso === undefined) return '—'
  const ms = (typeof iso === 'number' ? iso : new Date(iso).getTime()) - Date.now()
  if (Number.isNaN(ms)) return '—'

  const abs = Math.abs(ms)
  const unidades: Array<[Intl.RelativeTimeFormatUnit, number]> = [
    ['year', 365 * 24 * 3600_000],
    ['month', 30 * 24 * 3600_000],
    ['day', 24 * 3600_000],
    ['hour', 3600_000],
    ['minute', 60_000],
    ['second', 1000]
  ]

  for (const [unidad, tamaño] of unidades) {
    if (abs >= tamaño || unidad === 'second') {
      return relFmt(locale).format(Math.round(ms / tamaño), unidad)
    }
  }
  return '—'
}

export function formatearNumero (n: number, locale: Locale, decimales = 2): string {
  if (!Number.isFinite(n)) return '—'
  return numFmt(locale, { minimumFractionDigits: decimales, maximumFractionDigits: decimales }).format(n)
}

/**
 * Un importe en CRÉDITOS, la moneda interna del panel.
 *
 * Seis decimales SIEMPRE, aunque sobren ceros. Es la escala real de
 * `users.credits` (`DECIMAL(12,6)`), así que lo que se lee en pantalla es
 * exactamente lo que hay en la base.
 *
 * Fijo y no adaptativo, y eso es una corrección: hubo dos reglas adaptativas
 * conviviendo —una para tarifas y otra para saldos, con umbrales distintos— y lo
 * único que lograron fue que el mismo número se escribiera distinto según la
 * pantalla que lo mostrara. Ver `DECIMALES_CREDITO`.
 */
export function formatearCredito (n: number, locale: Locale): string {
  return formatearNumero(n, locale, DECIMALES_CREDITO)
}

/**
 * Un importe en PESOS: el precio del crédito, el total que se paga en la
 * pasarela, cualquier cosa que lleve `payment_currency` al lado.
 *
 * **No es un formateador de dinero genérico**, y ahí estuvo la trampa: se usaba
 * indistintamente para las dos monedas, así que los créditos que pasaban por acá
 * salían redondeados a dos. Para créditos va `formatearCredito`.
 */
export function formatearMonto (n: number, locale: Locale): string {
  return formatearNumero(n, locale, 2)
}

/** Dónde va la etiqueta de la moneda respecto del número. */
export type PosicionMoneda = 'prefix' | 'suffix'

/**
 * El importe con la etiqueta de la moneda del lado que corresponde.
 *
 * `billing_settings.currency` es una etiqueta libre y no un código ISO —por eso
 * la trampa 1 del encabezado dice que nunca se use `style: 'currency'`—, así que
 * puede decir «créditos», que va detrás del número, o «$», que va delante. De
 * cuál de las dos es no hay forma de darse cuenta mirando el texto sin adivinar
 * («€» va detrás en casi toda Europa, «AR$» mide tres), así que lo dice
 * `currency_position` de los ajustes.
 *
 * Espejo de `conMoneda` del PDF: es lo que hace que la pantalla y el papel
 * escriban el importe igual. Los dos usan seis decimales fijos; si se cambia uno
 * hay que cambiar el otro, porque son copias y no un módulo compartido.
 *
 * Siempre se lo llama con `settings.currency`, o sea créditos: por eso formatea
 * con `formatearCredito` y no con `formatearMonto`.
 */
export function formatearConMoneda (
  n: number, locale: Locale, moneda: string | null | undefined, posicion: PosicionMoneda = 'suffix'
): string {
  return envolverMoneda(formatearCredito(n, locale), moneda, posicion)
}

/**
 * La misma composición, sobre un importe YA formateado.
 *
 * Existe porque el saldo pasa antes por `formatBalance`, que decide si el número
 * a mostrar es el saldo o la deuda, y recién después se formatea. Sin esta
 * variante,
 * esos lugares tendrían que volver a concatenar a mano —y ahí es donde se
 * escapa un «{monto} {moneda}» que ignora la posición configurada.
 */
export function envolverMoneda (
  texto: string, moneda: string | null | undefined, posicion: PosicionMoneda = 'suffix'
): string {
  if (!moneda) return texto
  return posicion === 'prefix' ? `${moneda} ${texto}` : `${texto} ${moneda}`
}

export function formatearBytes (bytes: number, locale: Locale): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  const unidades = ['B', 'KB', 'MB', 'GB', 'TB']
  let valor = bytes
  let i = 0
  while (valor >= 1024 && i < unidades.length - 1) { valor /= 1024; i++ }
  return `${formatearNumero(valor, locale, i === 0 ? 0 : 1)} ${unidades[i]}`
}

/** Hook con el idioma ya resuelto, para no repetirlo en cada llamada. */
export function useFormato () {
  const locale = useI18nStore((s) => s.locale)
  return {
    locale,
    fecha: (iso: string | null | undefined) => formatearFecha(iso, locale),
    fechaCorta: (iso: string | null | undefined) => formatearFechaCorta(iso, locale),
    desde: (iso: string | number | null | undefined) => formatearRelativo(iso, locale),
    numero: (n: number, decimales?: number) => formatearNumero(n, locale, decimales),
    /** Un importe en CRÉDITOS. Es el que va en casi todo el panel. */
    credito: (n: number) => formatearCredito(n, locale),
    /** Un importe en PESOS: solo pasarela de pago. Ver `formatearMonto`. */
    monto: (n: number) => formatearMonto(n, locale),
    conMoneda: (n: number, moneda: string | null | undefined, posicion: PosicionMoneda = 'suffix') =>
      formatearConMoneda(n, locale, moneda, posicion),
    /** Para un importe ya formateado (el saldo pasa por `formatBalance`). */
    envolverMoneda,
    bytes: (n: number) => formatearBytes(n, locale)
  }
}
