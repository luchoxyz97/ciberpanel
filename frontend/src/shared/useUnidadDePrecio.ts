import { useQuery } from '@tanstack/react-query'
import { billingApi, type BillingSettings } from '../api/endpoints'
import { useT } from '../i18n/t'
import { useFormato } from '../i18n/format'
import { HORAS_POR_UNIDAD, type Periodo } from './constants'
import { qk } from './queryKeys'

/**
 * En qué unidad de tiempo habla de dinero este panel.
 *
 * El precio se guarda **por hora** y se cobra **prorrateado por segundo** — eso
 * no lo cambia nadie y no depende de esto. Lo que decide
 * `billing_settings.price_unit` es cómo se ESCRIBE: el mismo plan puede leerse
 * «10 por mes», «0,0137 por hora» o «0,000228 por minuto» sin que cambie un
 * centavo de lo que se cobra. Ver `migrations/20260813000006_unidad_de_precio.js`.
 *
 * Está en `shared/` y no en la carpeta de administración por el mismo motivo que
 * `useOperationMode`: **no es un dato de administración**. El catálogo de
 * planes, el asistente de alta, el detalle de una VM, el resize y el tablero
 * muestran precios, y todos tienen que mostrarlos en la misma unidad. Antes cada
 * uno multiplicaba por `HORAS_MES` por su cuenta, que es la forma de que dos
 * pantallas terminen diciendo cosas distintas.
 *
 * **De dónde sale.** De `GET /billing/settings`, que ya trae `currency` y
 * `currency_position` —la misma clase de decisión: cómo se escribe un importe—
 * y que pide `plans.read`, o sea que lo tiene cualquier sesión. No hizo falta
 * ni un endpoint ni un permiso nuevo.
 *
 * **Mientras carga cae en `month`**, que es el valor de fábrica y lo que el
 * panel mostró siempre: un parpadeo hacia ahí no enseña nada que no se haya
 * visto. Al revés —arrancar en `hour`— haría que cada carga de pantalla mostrara
 * un precio distinto durante un instante, que es exactamente el susto que hay
 * que evitar cuando se habla de plata.
 */
export function useUnidadDePrecio () {
  const t = useT()
  const { credito, conMoneda } = useFormato()

  const query = useQuery({
    queryKey: qk.billingSettings,
    queryFn: () => billingApi.settings(),
    // Largo a propósito: esto cambia cuando un superadministrador toca la
    // pantalla de precios, o sea casi nunca, y se lee en cada navegación. Quien
    // lo cambia invalida la clave en el acto.
    staleTime: 5 * 60_000,
    // Un fallo acá no puede romper una pantalla: se sigue mostrando en meses.
    retry: 1
  })

  const settings: BillingSettings | undefined = query.data
  const unidad: Periodo = settings?.price_unit ?? 'month'
  const moneda = settings?.currency
  const posicion = settings?.currency_position ?? 'suffix'

  /** Lo que vale una tarifa horaria a lo largo de una unidad. */
  const enUnidad = (hourly: number, u: Periodo = unidad) => hourly * HORAS_POR_UNIDAD[u]

  return {
    ...query,
    unidad,
    moneda,
    posicion,
    /** «por hora». Para poner al lado de un número. */
    etiqueta: t(`common.period.per.${unidad}`),
    /** «/h». Para un encabezado de tabla, donde no entra la forma larga. */
    corta: t(`common.period.short.${unidad}`),
    /** El importe, en la unidad vigente y sin etiqueta de moneda. */
    precio: (hourly: number) => credito(enUnidad(hourly)),
    /** El importe con su moneda, que es como va en casi todas las pantallas. */
    precioConMoneda: (hourly: number) => conMoneda(enUnidad(hourly), moneda, posicion),
    /** El número pelado, para ordenar una columna o comparar. */
    valor: enUnidad,
    /**
     * La referencia en otra cadencia: «· $0,50 por hora · $365 por mes».
     *
     * Va debajo del precio grande, chiquita. Vender por minuto sin decir cuánto
     * sale el mes esconde el precio real, y quien lo descubre al mes siguiente
     * ya está enojado. Se muestran hora y mes —las dos escalas en las que
     * cualquiera sabe si algo es caro— salteando la que ya es la unidad de
     * venta, que está justo arriba.
     */
    equivalencia: (hourly: number) => (['hour', 'month'] as Periodo[])
      .filter((u) => u !== unidad)
      .map((u) => `${conMoneda(enUnidad(hourly, u), moneda, posicion)} ${t(`common.period.per.${u}`)}`)
      .join(' · ')
  }
}
