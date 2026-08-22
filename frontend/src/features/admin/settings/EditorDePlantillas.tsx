import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Button, Card, CardContent, Chip, Dialog, DialogActions, DialogContent,
  DialogTitle, Divider, Stack, TextField, Typography
} from '@mui/material'
import RestoreIcon from '@mui/icons-material/RestoreOutlined'
import { settingsApi, type EmailTemplate } from '../../../api/endpoints'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { errorMessage } from '../../../shared/errorMessage'
import { qk } from '../../../shared/queryKeys'
import { useT } from '../../../i18n/t'

export function EditorDePlantillas ({ onError, onToast, fecha }: {
  onError: (m: string | null) => void
  onToast: (m: string) => void
  fecha: (iso: string | null) => string
}) {
  const t = useT()
  const qc = useQueryClient()

  const query = useQuery({ queryKey: qk.emailTemplates, queryFn: settingsApi.templates })

  const [seleccion, setSeleccion] = useState<EmailTemplate | null>(null)
  const [borrador, setBorrador] = useState({ subject: '', body_html: '' })
  const [preview, setPreview] = useState<string | null>(null)
  const [restaurando, setRestaurando] = useState<EmailTemplate | null>(null)

  const invalidar = () => qc.invalidateQueries({ queryKey: qk.emailTemplates })

  const guardar = useMutation({
    mutationFn: () => settingsApi.saveTemplate(seleccion!.template_key, seleccion!.locale, borrador),
    onSuccess: (r) => {
      invalidar(); setSeleccion(null)
      onToast(r.avisos?.length ? r.avisos[0] : t('admin.templates.saved'))
    },
    onError: (e) => onError(errorMessage(e))
  })

  const restaurar = useMutation({
    mutationFn: (tpl: EmailTemplate) => settingsApi.resetTemplate(tpl.template_key, tpl.locale),
    onSuccess: () => { invalidar(); setRestaurando(null); onToast(t('admin.templates.restored')) },
    onError: (e) => onError(errorMessage(e))
  })

  const previsualizar = useMutation({
    mutationFn: () => settingsApi.previewTemplate({
      template_key: seleccion!.template_key,
      locale: seleccion!.locale,
      ...borrador
    }),
    onSuccess: (r) => setPreview(r.html),
    onError: (e) => onError(errorMessage(e))
  })

  function abrir (tpl: EmailTemplate) {
    setSeleccion(tpl)
    setBorrador({ subject: tpl.subject, body_html: tpl.body_html })
  }

  const plantillas = query.data || []

  return (
    <Box>
      <Card>
        <CardContent sx={{ p: 0 }}>
          {plantillas.map((tpl, i) => (
            <Box key={`${tpl.template_key}:${tpl.locale}`}>
              {i > 0 && <Divider />}
              <Stack
                direction="row" spacing={2} alignItems="center"
                sx={{ p: 2, cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' } }}
                onClick={() => abrir(tpl)}
              >
                <Chip size="small" label={tpl.locale.toUpperCase()} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{tpl.template_key}</Typography>
                  <Typography variant="caption" color="text.secondary" noWrap display="block">
                    {tpl.descripcion || tpl.subject}
                  </Typography>
                </Box>
                {tpl.personalizada && <Chip size="small" color="primary" label={t('admin.templates.customized')} />}
                <Typography variant="caption" color="text.secondary">{fecha(tpl.updated_at)}</Typography>
              </Stack>
            </Box>
          ))}
        </CardContent>
      </Card>

      <Dialog open={Boolean(seleccion)} onClose={() => setSeleccion(null)} fullWidth maxWidth="md">
        <DialogTitle>
          {seleccion?.template_key} · {seleccion?.locale.toUpperCase()}
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <TextField
              label={t('admin.templates.subject')} value={borrador.subject}
              onChange={(e) => setBorrador({ ...borrador, subject: e.target.value })}
            />
            <TextField
              label={t('admin.templates.body')} value={borrador.body_html} multiline minRows={14}
              onChange={(e) => setBorrador({ ...borrador, body_html: e.target.value })}
              inputProps={{ style: { fontFamily: 'monospace', fontSize: 13 } }}
            />
            <Box>
              <Typography variant="caption" color="text.secondary" display="block">
                {t('admin.templates.variables')} — {t('admin.templates.variablesHint')}
              </Typography>
              <Stack direction="row" spacing={0.5} sx={{ flexWrap: 'wrap', gap: 0.5, mt: 0.5 }}>
                {(seleccion?.variables || []).map((v) => (
                  <Chip key={v} size="small" label={`{{${v}}}`} sx={{ fontFamily: 'monospace' }} />
                ))}
              </Stack>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          {seleccion?.personalizada && (
            <Button
              startIcon={<RestoreIcon />} color="inherit"
              onClick={() => setRestaurando(seleccion)}
            >
              {t('admin.templates.reset')}
            </Button>
          )}
          <Box sx={{ flex: 1 }} />
          <Button onClick={() => previsualizar.mutate()} disabled={previsualizar.isPending}>
            {t('admin.templates.preview')}
          </Button>
          <Button onClick={() => setSeleccion(null)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" onClick={() => guardar.mutate()} disabled={guardar.isPending}>
            {t('common.actions.save')}
          </Button>
        </DialogActions>
      </Dialog>

      {/* La previsualización va en un IFRAME AISLADO con `sandbox` y sin
          `allow-scripts`. Nunca `dangerouslySetInnerHTML`: eso pondría el cuerpo
          de la plantilla en el mismo origen que la sesión del superadmin, y el
          saneado del guardado es un filtro por regex, no una defensa contra un
          autor hostil. */}
      <Dialog open={Boolean(preview)} onClose={() => setPreview(null)} fullWidth maxWidth="md">
        <DialogTitle>{t('admin.templates.preview')}</DialogTitle>
        <DialogContent>
          <Box
            component="iframe"
            sandbox=""
            srcDoc={preview || ''}
            sx={{ width: '100%', height: 520, border: 1, borderColor: 'divider', borderRadius: 1 }}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPreview(null)}>{t('common.actions.close')}</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(restaurando)}
        title={t('admin.templates.reset')}
        message={t('admin.templates.resetConfirm')}
        confirmLabel={t('common.actions.revert')}
        loading={restaurar.isPending}
        onConfirm={() => restaurando && restaurar.mutate(restaurando)}
        onClose={() => setRestaurando(null)}
      />
    </Box>
  )
}
