import { HORAS_POR_UNIDAD, DECIMALES_TARIFA, type Periodo } from './constants'
import type { Plan, BillingSettings } from '../api/endpoints'

/**
 * El cálculo de tarifas del panel, en un solo lugar.
 *
 * `tarifaHoraria` es la misma fórmula que `billing.rateFor` del backend, y
 * estaba escrita a mano dentro del asistente de alta de VM. Con la pantalla de
 * presupuestos habría quedado una tercera copia — y la copia que se desincroniza
 * no falla: muestra un precio distinto al que se cobra, que es peor.
 *
 * **La cifra que vale sigue siendo la del servidor.** Esto sirve para pintar el
 * precio de una tarjeta de plan mientras el usuario elige, sin ir y volver por
 * la red en cada tecla. Todo lo que se guarda o se le promete a alguien lo
 * calcula el backend.
 *
 * La TABLA de unidades ya no vive acá sino en `constants.ts`: desde que la
 * unidad de venta se elige, la usan también los tipos de la API y los
 * formateadores, y una tabla con dos hogares es una tabla que se separa.
 */

/** Las horas que abarca «5 meses». */
export function horasDe (unidad: Periodo, cantidad: number): number {
  return HORAS_POR_UNIDAD[unidad] * cantidad
}

/** Lo que cuesta una tarifa horaria a lo largo del período pedido. */
export function porPeriodo (hourly: number, unidad: Periodo, cantidad: number): number {
  return hourly * horasDe(unidad, cantidad)
}

/** La misma canasta expresada en cada cadencia. */
export function equivalencias (hourly: number): Record<Periodo, number> {
  return {
    minute: hourly * HORAS_POR_UNIDAD.minute,
    hour: hourly * HORAS_POR_UNIDAD.hour,
    day: hourly * HORAS_POR_UNIDAD.day,
    month: hourly * HORAS_POR_UNIDAD.month,
    year: hourly * HORAS_POR_UNIDAD.year
  }
}

/**
 * El camino de vuelta: el precio escrito en una unidad, pasado a tarifa horaria.
 *
 * Es lo que hace el formulario de planes cuando alguien escribe «10» con la
 * unidad en «mes». Va acá y no suelto en la pantalla porque tiene que ser el
 * inverso EXACTO de `porPeriodo`, y dos fórmulas inversas escritas en archivos
 * distintos son dos fórmulas que dejan de serlo.
 */
export function aTarifaHoraria (monto: number, unidad: Periodo): number {
  return monto / HORAS_POR_UNIDAD[unidad]
}

/** Dos tarifas horarias son la misma si la base las guarda igual. */
function mismaTarifa (a: number, b: number): boolean {
  return a.toFixed(DECIMALES_TARIFA) === b.toFixed(DECIMALES_TARIFA)
}

/**
 * El precio que hay que ESCRIBIR en un formulario para que, al volver a tarifa
 * horaria, dé exactamente la que ya estaba guardada.
 *
 * No es `hourly * horas` a secas, y la diferencia importa: un plan cargado como
 * «5 por mes» se guarda `0,0068493151` por hora, y multiplicarlo de vuelta da
 * `5,000000023`. Ese número no es incorrecto, pero es el que el formulario
 * REESCRIBE al guardar, así que aparecería en pantalla, se guardaría tal cual y
 * el plan se leería distinto cada vez que alguien abre el diálogo y acepta.
 *
 * Entonces se busca la escritura MÁS CORTA que sigue siendo la misma tarifa: «5»
 * para el mes, `0,000114155252` para el minuto. Que la unidad chica pida más
 * dígitos no es un defecto — ése ES el precio por minuto de un plan pensado por
 * mes—, y lo que garantiza es lo único que se le pide a esto: escribir un
 * precio, cambiar de unidad, volver y encontrar el mismo precio.
 */
export function montoEnUnidad (hourly: number, unidad: Periodo): number {
  const exacto = hourly * HORAS_POR_UNIDAD[unidad]
  // El techo va cuatro por encima de la escala de la base: convertir a minutos
  // multiplica el error por 60, así que la unidad más chica necesita ~2 dígitos
  // más que la columna para volver sin perder nada.
  for (let d = 2; d <= DECIMALES_TARIFA + 4; d++) {
    const candidato = Number(exacto.toFixed(d))
    if (mismaTarifa(aTarifaHoraria(candidato, unidad), hourly)) return candidato
  }
  return Number(exacto.toFixed(DECIMALES_TARIFA + 4))
}

/**
 * La tarifa horaria de una VM. **Espejo exacto de `billing.rateFor`.**
 *
 * Con plan: el precio del plan MÁS la IP pública, que se cobra aparte tenga plan
 * o no — el plan pone el cómputo, y la IPv4 dedicada es un recurso escaso e
 * independiente que una VM en NAT compartida no usa.
 *
 * El precio de la IP sale de `effective_public_ip_price_per_hour` del plan
 * elegido, que ya trae resuelta la herencia del global (un plan puede fijar el
 * suyo, y `null` significa «seguí al global», que no es lo mismo que 0). Las VMs
 * a medida no tienen plan del cual heredar y usan siempre el global.
 */
export function tarifaHoraria (opts: {
  plan?: Plan | null
  settings?: Pick<BillingSettings, 'price_per_vcpu_hour' | 'price_per_gb_ram_hour' | 'price_per_gb_disk_hour' | 'price_per_public_ip_hour'> | null
  vcpus?: number
  memoryMb?: number
  diskGb?: number
  publicIp: boolean
  exento?: boolean
}): { total: number, computo: number, ip: number } {
  const { plan, settings, vcpus = 0, memoryMb = 0, diskGb = 0, publicIp, exento } = opts

  if (exento) return { total: 0, computo: 0, ip: 0 }

  const ipGlobal = settings?.price_per_public_ip_hour ?? 0
  const ip = !publicIp ? 0 : (plan?.effective_public_ip_price_per_hour ?? ipGlobal)

  const computo = plan
    ? plan.price_per_hour
    : (settings
        ? settings.price_per_vcpu_hour * vcpus +
          settings.price_per_gb_ram_hour * (memoryMb / 1024) +
          settings.price_per_gb_disk_hour * diskGb
        : 0)

  return { total: computo + ip, computo, ip }
}
