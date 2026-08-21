import { Stack, TextField, Typography } from '@mui/material'
import { useT } from '../i18n/t'

/**
 * Cuatro ruedas: días, horas, minutos y segundos.
 *
 * ------------------------------------------------------------------------
 * POR QUE CUATRO CAMPOS Y NO UNO
 * ------------------------------------------------------------------------
 *
 * El saldo se guarda como un número solo, así que un campo «minutos» alcanzaría
 * para escribirlo. Pero regalarle tres días a alguien serían 4320, y ese número
 * hay que sacarlo con la calculadora antes de tipearlo — que es donde se pone un
 * cero de más y se regala un mes. Con las cuatro ruedas, «tres días» se escribe
 * poniendo un 3 donde dice días.
 *
 * ------------------------------------------------------------------------
 * DECISIONES QUE PARECEN DETALLES
 * ------------------------------------------------------------------------
 *
 * - **No se normaliza mientras se escribe.** Poner 90 en minutos es válido y se
 *   queda como 90: si el campo saltara solo a «1 h 30 m», el cursor se movería
 *   abajo de los dedos. La suma es la que normaliza, y recién al guardar.
 * - **Se puede vaciar un campo.** Un `''` cuenta como cero. Sin esto, borrar el
 *   contenido para escribir otro número devolvía un `0` pegado adelante y salía
 *   `05`.
 * - **`inputMode="numeric"`**: en el teléfono levanta el teclado de números y no
 *   el de letras, que es el único que sirve acá.
 */
export type Reloj = { dias: string, horas: string, minutos: string, segundos: string }

export const RELOJ_CERO: Reloj = { dias: '', horas: '', minutos: '', segundos: '' }

/** Segundos → las cuatro ruedas. Los campos en cero quedan vacíos, no en «0». */
export function relojDesdeSegundos (total: number): Reloj {
  const t = Math.max(0, Math.round(total))
  const dias = Math.floor(t / 86400)
  const horas = Math.floor((t % 86400) / 3600)
  const minutos = Math.floor((t % 3600) / 60)
  const segundos = t % 60
  const v = (n: number) => (n === 0 ? '' : String(n))
  return { dias: v(dias), horas: v(horas), minutos: v(minutos), segundos: v(segundos) }
}

/** Las cuatro ruedas → segundos. */
export function segundosDeReloj (r: Reloj): number {
  const n = (s: string) => Math.max(0, Math.floor(Number(s) || 0))
  return n(r.dias) * 86400 + n(r.horas) * 3600 + n(r.minutos) * 60 + n(r.segundos)
}

/**
 * «2 d 3 h 15 m», para leer un total de un vistazo. Los ceros no se escriben.
 *
 * Las unidades van abreviadas y en una sola letra a propósito: son las mismas en
 * castellano y en inglés (d/h/m/s), así que no hay nada que traducir salvo el
 * «nada» del cero — que sí se pasa por parámetro, porque es una palabra.
 */
export function tiempoLegible (totalSegundos: number, cero = 'nada'): string {
  const t = Math.max(0, Math.round(totalSegundos))
  if (t === 0) return cero
  const partes: string[] = []
  const d = Math.floor(t / 86400)
  const h = Math.floor((t % 86400) / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = t % 60
  if (d) partes.push(`${d} d`)
  if (h) partes.push(`${h} h`)
  if (m) partes.push(`${m} m`)
  if (s) partes.push(`${s} s`)
  return partes.join(' ')
}

const RUEDAS: Array<{ clave: keyof Reloj, etiqueta: string, max: number }> = [
  { clave: 'dias', etiqueta: 'time.days', max: 365 },
  { clave: 'horas', etiqueta: 'time.hours', max: 23 },
  { clave: 'minutos', etiqueta: 'time.minutes', max: 59 },
  { clave: 'segundos', etiqueta: 'time.seconds', max: 59 }
]

export function RuedasDeTiempo ({ valor, onChange, disabled }: {
  valor: Reloj
  onChange: (r: Reloj) => void
  disabled?: boolean
}) {
  const t = useT()
  return (
    <Stack spacing={1}>
      {/* En fila y con `flex: 1`: en un teléfono de 360 px entran las cuatro
          justas, y apiladas serían cuatro renglones para escribir un número. */}
      <Stack direction="row" spacing={1}>
        {RUEDAS.map(({ clave, etiqueta, max }) => (
          <TextField
            key={clave} label={t(etiqueta)} disabled={disabled}
            value={valor[clave]} size="small" sx={{ flex: 1 }}
            slotProps={{
              htmlInput: { inputMode: 'numeric', pattern: '[0-9]*', min: 0, max, style: { textAlign: 'center' } }
            }}
            onChange={(e) => {
              // Solo dígitos, y nunca más de lo que la rueda admite: 99 horas no
              // es un error de tipeo que valga la pena aceptar y después
              // "arreglar" convirtiéndolo en cuatro días.
              const limpio = e.target.value.replace(/\D/g, '').slice(0, 4)
              const n = Number(limpio)
              if (limpio !== '' && n > max) return
              onChange({ ...valor, [clave]: limpio })
            }}
          />
        ))}
      </Stack>
      <Typography variant="caption" color="text.secondary">
        {t('time.total', { value: tiempoLegible(segundosDeReloj(valor), t('time.nothing')) })}
      </Typography>
    </Stack>
  )
}
