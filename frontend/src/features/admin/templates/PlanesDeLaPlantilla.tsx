import { useEffect, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Box, Button, Chip, Stack, TextField, Typography } from '@mui/material'
import { templatesApi, type OsTemplate, type PlanDePlantilla } from '../../../api/endpoints'
import { errorMessage } from '../../../shared/errorMessage'
import { useT } from '../../../i18n/t'

/**
 * Cuánta máquina le toca a esta imagen, clase por clase.
 *
 * ------------------------------------------------------------------------
 * POR QUÉ ESTO NO ES UN CAMPO DE LA PLANTILLA NI UNO DE LA CLASE
 * ------------------------------------------------------------------------
 *
 * Porque la respuesta correcta depende de LAS DOS. Un Windows 11 con 2 GB no
 * arranca. Un XFCE sobre Debian con 8 GB es hierro del host regalado. Y el
 * mismo Windows tiene que dar menos en la sesión gratis que en la paga, si es
 * que se ofrece gratis. Es una tabla de dos entradas, y por eso vive en una
 * tabla propia.
 *
 * La plantilla, por su lado, sólo declara MÍNIMOS —`min_disk_gb`,
 * `min_memory_mb`— y ni siquiera habla de núcleos: el tamaño no es una
 * propiedad de la imagen, es de lo que se vende.
 *
 * ------------------------------------------------------------------------
 * SIEMPRE HAY NÚMEROS, Y SE DICE CUÁLES TODAVÍA SON HEREDADOS
 * ------------------------------------------------------------------------
 *
 * Una imagen recién publicada no tiene plan propio y usa el tamaño de la clase.
 * Los campos igual se rellenan con ESE número —el que la máquina va a entregar
 * de verdad— y al lado dice «por defecto». Dejarlos vacíos sería más "puro" y
 * peor: el valor efectivo quedaría invisible, y la pregunta «¿cuántos núcleos
 * da esta imagen?» volvería a no tener respuesta en ninguna pantalla, que es
 * exactamente el problema del que salió todo esto.
 *
 * Guardar lo fija. Y el tamaño de la clase ya no se edita en ningún lado: era
 * el mismo número en dos pantallas.
 */

const CLASES: Array<{ clave: 'gratis' | 'paga', etiqueta: string }> = [
  { clave: 'gratis', etiqueta: 'templates.offeredFree' },
  { clave: 'paga', etiqueta: 'templates.offeredPaid' }
]

export function PlanesDeLaPlantilla ({ plantilla, disabled, onCambio, onError }: {
  plantilla: OsTemplate
  disabled: boolean
  onCambio: () => void
  onError: (m: string) => void
}) {
  const t = useT()
  return (
    <Box sx={{ mt: 1.5 }}>
      <Typography variant="caption" color="text.secondary" display="block">
        {t('templates.plans.title')}
      </Typography>
      <Stack spacing={1} sx={{ mt: 0.5 }}>
        {CLASES.map((c) => (
          <FilaDePlan
            key={c.clave}
            plantilla={plantilla}
            clave={c.clave}
            etiqueta={t(c.etiqueta)}
            plan={plantilla.planes?.[c.clave] ?? null}
            disabled={disabled}
            onCambio={onCambio}
            onError={onError}
          />
        ))}
      </Stack>
    </Box>
  )
}

function FilaDePlan ({ plantilla, clave, etiqueta, plan, disabled, onCambio, onError }: {
  plantilla: OsTemplate
  clave: 'gratis' | 'paga'
  etiqueta: string
  plan: PlanDePlantilla | null
  disabled: boolean
  onCambio: () => void
  onError: (m: string) => void
}) {
  const t = useT()
  // Los mínimos de la imagen son el piso de los campos, y se muestran como
  // ayuda: un clon nunca puede ser más chico que su backing file, así que pedir
  // menos disco no falla acá sino al entregarle la máquina a alguien.
  const [form, setForm] = useState({
    vcpus: String(plan?.vcpus ?? ''),
    memoria_mb: String(plan?.memoria_mb ?? ''),
    disco_gb: String(plan?.disco_gb ?? '')
  })
  useEffect(() => {
    setForm({
      vcpus: String(plan?.vcpus ?? ''),
      memoria_mb: String(plan?.memoria_mb ?? ''),
      disco_gb: String(plan?.disco_gb ?? '')
    })
  }, [plan?.vcpus, plan?.memoria_mb, plan?.disco_gb, plan?.propio])

  const guardar = useMutation({
    mutationFn: () => templatesApi.ponerPlan(plantilla.id, clave, {
      vcpus: Number(form.vcpus),
      memoria_mb: Number(form.memoria_mb),
      disco_gb: Number(form.disco_gb)
    }),
    onSuccess: onCambio,
    onError: (e) => onError(errorMessage(e))
  })

  const completo = Boolean(form.vcpus && form.memoria_mb && form.disco_gb)
  // «Cambiado» incluye el caso de un plan heredado sin tocar: guardarlo tal cual
  // es una decisión válida --- fijarlo en el valor que hoy tiene ---.
  const cambiado = completo && (
    !plan?.propio ||
    Number(form.vcpus) !== plan.vcpus ||
    Number(form.memoria_mb) !== plan.memoria_mb ||
    Number(form.disco_gb) !== plan.disco_gb
  )
  const trabajando = guardar.isPending

  const campo = (k: keyof typeof form, etiquetaCampo: string, min?: number) => (
    <TextField
      size="small" type="number" label={etiquetaCampo} value={form[k]}
      disabled={disabled || trabajando}
      onChange={(e) => setForm({ ...form, [k]: e.target.value })}
      slotProps={{ htmlInput: { min }, inputLabel: { shrink: true } }}
      sx={{ width: 96 }}
    />
  )

  return (
    <Box>
      <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap>
        <Chip size="small" label={etiqueta} sx={{ minWidth: 62 }} />
        {campo('vcpus', t('admin.budget.vmVcpus'), 1)}
        {campo('memoria_mb', t('admin.budget.vmRamMb'), plantilla.min_memory_mb)}
        {campo('disco_gb', t('admin.budget.vmDiskGb'), plantilla.min_disk_gb)}
        {cambiado && (
          <Button size="small" variant="contained" disabled={disabled || trabajando}
            onClick={() => guardar.mutate()}>
            {t('common.actions.save')}
          </Button>
        )}
      </Stack>
      {!plan?.propio && (
        <Typography variant="caption" color="text.secondary">
          {t('templates.plans.usingClass')}
        </Typography>
      )}
    </Box>
  )
}
