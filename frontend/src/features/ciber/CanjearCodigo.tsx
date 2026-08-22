import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Alert, Box, Button, Collapse, Stack, TextField, Typography } from '@mui/material'
import RedeemIcon from '@mui/icons-material/RedeemOutlined'
import { apiRequest } from '../../api/client'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'

/**
 * Canjear un código de tiempo.
 *
 * ------------------------------------------------------------------------
 * ARRANCA PLEGADO, Y ESO ES LA MITAD DEL DISEÑO
 * ------------------------------------------------------------------------
 *
 * La pantalla del cliente es un botón grande y nada más: cada cosa que se agrega
 * es una oportunidad más de que alguien se vaya antes de haber visto el
 * producto. Un campo de texto siempre visible le pregunta a todo el mundo por un
 * código que el 95% no tiene.
 *
 * Plegado es un renglón chico que sólo ve quien lo está buscando —porque tiene
 * un papel en la mano— y desplegado es un campo y un botón.
 *
 * ------------------------------------------------------------------------
 * LO QUE SE ESCRIBE SE NORMALIZA MIENTRAS SE ESCRIBE
 * ------------------------------------------------------------------------
 *
 * Mayúsculas y sin espacios, igual que el servidor. No es cosmética: quien lo
 * copia de un papel escribe «ab cd 12», y si el campo mostrara eso tal cual, un
 * rechazo se leería como «el código no sirve» en vez de «lo tipeaste distinto».
 * Viéndolo ya normalizado, lo que hay en pantalla es exactamente lo que se va a
 * comparar.
 */
export function CanjearCodigo () {
  const t = useT()
  const qc = useQueryClient()
  const [abierto, setAbierto] = useState(false)
  const [codigo, setCodigo] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [exito, setExito] = useState<string | null>(null)

  const canjear = useMutation({
    mutationFn: () => apiRequest<{ minutos_acreditados: number, minutos: number }>(
      '/tiempo/codigos/canjear', { method: 'POST', body: { codigo } }
    ),
    onSuccess: (r) => {
      setError(null)
      setCodigo('')
      setExito(t('ciber.code.credited', { n: r.minutos_acreditados }))
      // El saldo de la barra y la pantalla entera: los minutos acaban de
      // cambiar, y verlos viejos después de canjear se lee como que no funcionó.
      qc.invalidateQueries({ queryKey: ['ciber'] })
    },
    onError: (e) => { setExito(null); setError(errorMessage(e, t('ciber.code.failed'))) }
  })

  return (
    <Box sx={{ mt: 1 }}>
      {!abierto && (
        <Button
          size="small" startIcon={<RedeemIcon />} color="inherit"
          sx={{ opacity: 0.75 }}
          onClick={() => setAbierto(true)}
        >
          {t('ciber.code.have')}
        </Button>
      )}

      <Collapse in={abierto}>
        <Stack spacing={1} sx={{ mt: 1 }}>
          <Stack direction="row" spacing={1}>
            <TextField
              size="small" fullWidth autoFocus
              label={t('ciber.code.label')}
              value={codigo}
              slotProps={{ htmlInput: { autoCapitalize: 'characters', autoCorrect: 'off', spellCheck: false } }}
              onChange={(e) => setCodigo(e.target.value.toUpperCase().replace(/\s+/g, ''))}
              onKeyDown={(e) => { if (e.key === 'Enter' && codigo) canjear.mutate() }}
            />
            <Button
              variant="contained" sx={{ flexShrink: 0 }}
              disabled={!codigo || canjear.isPending}
              onClick={() => canjear.mutate()}
            >
              {t('ciber.code.redeem')}
            </Button>
          </Stack>
          <Typography variant="caption" color="text.secondary">
            {t('ciber.code.hint')}
          </Typography>
        </Stack>
      </Collapse>

      {exito && <Alert severity="success" sx={{ mt: 1 }} onClose={() => setExito(null)}>{exito}</Alert>}
      {error && <Alert severity="error" sx={{ mt: 1 }} onClose={() => setError(null)}>{error}</Alert>}
    </Box>
  )
}
