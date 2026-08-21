import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  Dialog, DialogTitle, DialogContent, DialogActions, Button, Stack, Typography,
  Alert, Box, IconButton, Tooltip, CircularProgress
} from '@mui/material'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import KeyboardIcon from '@mui/icons-material/KeyboardOutlined'
import { vmsApi, type Vm } from '../../api/endpoints'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { useT } from '../../i18n/t'

/**
 * Preparar una VM para que pueda ser plantilla.
 *
 * Le monta el kit de aprovisionamiento —cloud-init o cloudbase-init, el agente
 * de invitado, los drivers virtio— y muestra el comando que hay que correr
 * adentro. **No se dispara solo a propósito**: el canal que lo dispararía, el
 * agente de invitado, es justamente una de las cosas que el kit instala, así que
 * en la VM donde hace falta no está.
 *
 * El botón «Tecleármelo» es lo que hace usable esto desde el teléfono: manda el
 * comando por `send-key`, que funciona sin red, sin puertos y sin agente. La
 * alternativa es escribir a mano una ruta larga sobre la consola con el teclado en
 * pantalla.
 */
export function PrepareTemplateDialog ({ vm, open, onClose }: {
  vm: Vm
  open: boolean
  onClose: () => void
}) {
  const t = useT()
  const [error, setError] = useState<string | null>(null)
  const [tecleado, setTecleado] = useState(false)
  const [copiado, setCopiado] = useState(false)

  const prepare = useMutation({
    mutationFn: () => vmsApi.prepareTemplate(vm.id),
    onError: (e) => setError(errorMessage(e))
  })

  // Enter aparte del texto: `send-key` manda pulsaciones, así que la tecla que
  // ejecuta el comando es una más y no viaja adentro de la cadena.
  const teclear = useMutation({
    mutationFn: async () => {
      await vmsApi.type(vm.id, { text: prepare.data!.comando })
      await vmsApi.type(vm.id, { key: 'enter' })
    },
    onSuccess: () => setTecleado(true),
    onError: (e) => setError(errorMessage(e))
  })

  function cerrar () {
    setError(null); setTecleado(false); setCopiado(false)
    prepare.reset(); teclear.reset()
    onClose()
  }

  const comando = prepare.data?.comando

  return (
    <Dialog open={open} onClose={cerrar} fullWidth maxWidth="sm">
      <DialogTitle>{t('templates.prepare.title', { name: vm.name })}</DialogTitle>
      <DialogContent>
        <ErrorAlert error={error} onClose={() => setError(null)} />

        {!comando && (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              {t('templates.prepare.intro')}
            </Typography>
            <Alert severity="info">{t('templates.prepare.whatItDoes')}</Alert>
          </Stack>
        )}

        {comando && (
          <Stack spacing={2}>
            <Alert severity="success">{t('templates.prepare.mounted')}</Alert>

            <Box>
              <Typography variant="caption" color="text.secondary">
                {t('templates.prepare.runThis')}
              </Typography>
              {/*
                `overflow-x: auto` y no `word-break`: el comando es una sola
                unidad y partirlo en dos renglones invita a copiar la mitad.
              */}
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
                <Box
                  component="code"
                  sx={{
                    flex: 1, minWidth: 0, overflowX: 'auto', whiteSpace: 'nowrap',
                    p: 1, borderRadius: 1, bgcolor: 'action.hover', fontSize: 13
                  }}
                >
                  {comando}
                </Box>
                <Tooltip title={t(copiado ? 'common.actions.copied' : 'common.actions.copy')}>
                  <IconButton
                    size="small"
                    onClick={() => {
                      navigator.clipboard.writeText(comando).then(() => setCopiado(true)).catch(() => {})
                    }}
                  >
                    <ContentCopyIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Stack>
            </Box>

            <Button
              variant="outlined"
              startIcon={teclear.isPending ? <CircularProgress size={16} /> : <KeyboardIcon />}
              disabled={teclear.isPending || tecleado}
              onClick={() => { setError(null); teclear.mutate() }}
            >
              {t(tecleado ? 'templates.prepare.typed' : 'templates.prepare.typeItForMe')}
            </Button>
            <Typography variant="caption" color="text.secondary">
              {t('templates.prepare.typeHint')}
            </Typography>

            {/*
              Lo que cierra el paso. `setup.ps1` termina en `sysprep /generalize
              /shutdown` y el `setup.sh` de Linux en `poweroff`: el apagado ES la
              señal, en las dos familias.
            */}
            <Alert severity="warning">{t('templates.prepare.waitForShutdown')}</Alert>
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={cerrar}>{t(comando ? 'common.actions.close' : 'common.actions.cancel')}</Button>
        {!comando && (
          <Button
            variant="contained"
            disabled={prepare.isPending}
            onClick={() => { setError(null); prepare.mutate() }}
          >
            {t('templates.prepare.mount')}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  )
}
