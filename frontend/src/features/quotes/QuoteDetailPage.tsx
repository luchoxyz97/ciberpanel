import { useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Dialog, DialogActions, DialogContent,
  DialogTitle, Stack, TextField, Typography
} from '@mui/material'
import DownloadIcon from '@mui/icons-material/DownloadOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import EditIcon from '@mui/icons-material/EditOutlined'

import { quotesApi } from '../../api/endpoints'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { useToast } from '../../shared/useToast'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'
import { Informe } from './Informe'

/**
 * Un presupuesto guardado.
 *
 * Los números que se ven acá son los que quedaron CONGELADOS al guardarlo, no
 * los precios de hoy: es lo mismo que dice el PDF que el cliente tiene en la
 * mano, y de eso se trata que un presupuesto sea un documento. Para traerlo a
 * los precios de hoy está «duplicar y editar», que crea uno nuevo y deja los dos
 * — con lo cual se ve qué cambió.
 *
 * Por eso también sólo se editan el título y las notas: cambiar las líneas
 * conservando el número haría que el papel entregado y la pantalla dejaran de
 * coincidir.
 */
export function QuoteDetailPage () {
  const t = useT()
  const { fecha } = useFormato()
  const { id } = useParams()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()

  const [editando, setEditando] = useState(false)
  const [titulo, setTitulo] = useState('')
  const [notas, setNotas] = useState('')
  const [error, setError] = useState<string | null>(null)

  const query = useQuery({ queryKey: qk.quote(Number(id)), queryFn: () => quotesApi.get(Number(id)) })
  const q = query.data

  const guardar = useMutation({
    mutationFn: () => quotesApi.update(Number(id), { title: titulo, notes: notas || null }),
    onSuccess: () => {
      setEditando(false)
      qc.invalidateQueries({ queryKey: qk.quote(Number(id)) })
      qc.invalidateQueries({ queryKey: qk.quotesAll })
      setToast(t('quotes.detail.saved'))
    },
    onError: (e) => setError(errorMessage(e))
  })

  function abrirEdicion () {
    setTitulo(q?.title || '')
    setNotas(q?.notes || '')
    setEditando(true)
  }

  return (
    <Box>
      <PageHeader title={q?.number || '…'} subtitle={q?.title || undefined}>
        {q && (
          <Stack direction="row" spacing={1}>
            <Button variant="contained" startIcon={<DownloadIcon />}
              onClick={() => quotesApi.downloadPdf(q.id, q.number).catch((e) => setError(errorMessage(e)))}>
              {t('quotes.detail.download')}
            </Button>
            {/* Duplicar es re-postear el payload original: por eso el backend no
                necesita un endpoint propio para esto. */}
            <Button startIcon={<ContentCopyIcon />}
              onClick={() => navigate('/presupuestos/nuevo', { state: { payload: q.payload } })}>
              {t('quotes.detail.duplicate')}
            </Button>
            <Button startIcon={<EditIcon />} onClick={abrirEdicion}>{t('quotes.detail.edit')}</Button>
          </Stack>
        )}
      </PageHeader>

      <ErrorAlert error={query.isError ? errorMessage(query.error) : error} onClose={() => setError(null)} />

      {q && (
        <Stack spacing={2}>
          <Alert severity="info" variant="outlined">
            {t('quotes.detail.frozen', { date: fecha(q.created_at) })}
          </Alert>

          <Card>
            <CardContent>
              <Informe report={q.report} />
            </CardContent>
          </Card>

          {q.notes && (
            <Card>
              <CardContent>
                <Typography variant="subtitle2" sx={{ mb: 1 }}>{t('quotes.detail.notes')}</Typography>
                <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{q.notes}</Typography>
              </CardContent>
            </Card>
          )}
        </Stack>
      )}

      <Dialog open={editando} onClose={() => setEditando(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('quotes.detail.editTitle')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <TextField fullWidth label={t('quotes.builder.quoteTitle')} value={titulo}
              onChange={(e) => setTitulo(e.target.value.slice(0, 120))} />
            <TextField fullWidth multiline minRows={3} label={t('quotes.builder.notes')} value={notas}
              onChange={(e) => setNotas(e.target.value.slice(0, 2000))} />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditando(false)}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={guardar.isPending} onClick={() => guardar.mutate()}>
            {t('common.actions.save')}
          </Button>
        </DialogActions>
      </Dialog>
      {toast}
    </Box>
  )
}
