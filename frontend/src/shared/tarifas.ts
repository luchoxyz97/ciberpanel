import { HORAS_MES } from './constants'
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
 */

/**
 * Cuántas horas tiene cada unidad de tiempo que el panel sabe cotizar.
 *
 * Espejo de `HORAS_POR_UNIDAD` de `backend/src/utils/schemas.js`. `year` se
 * deriva de `HORAS_MES` y no se escribe 8760, por lo mismo que allá: los dos
 * valen igual hoy por construcción, y derivarlo garantiza que si alguien
 * discute el mes promedio el año lo acompañe.
 */
export const HORAS_POR_UNIDAD = {
  minute: 1 / 60,
  hour: 1,
  day: 24,
  month: HORAS_MES,
  year: HORAS_MES * 12
} as const

export type Periodo = keyof typeof HORAS_POR_UNIDAD

/** Las unidades en orden creciente: el orden en que se ofrecen. */
export const PERIODOS: Periodo[] = ['minute', 'hour', 'day', 'month', 'year']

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
