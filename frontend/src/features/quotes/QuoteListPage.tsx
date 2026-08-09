import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Button, Card, IconButton, Table, TableBody, TableCell, TableHead,
  TableRow, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import DownloadIcon from '@mui/icons-material/DownloadOutlined'
import ReceiptLongIcon from '@mui/icons-material/ReceiptLongOutlined'

import { quotesApi, type QuoteRow } from '../../api/endpoints'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { EmptyState } from '../../shared/EmptyState'
import { PageHeader } from '../../shared/PageHeader'
import { useToast } from '../../shared/useToast'
import { useDebounced } from '../../shared/useDebounced'
import { ConfirmDialog } from '../../components/ConfirmDialog'
import { useFormato } from '../../i18n/format'
import { useT } from '../../i18n/t'
import { useAuthStore } from '../../auth/store'

/**
 * Los presupuestos.
 *
 * **La MISMA pantalla sirve al usuario y al equipo**, igual que la bandeja de
 * soporte: quien tiene `quotes.read.all` ve los de todos, con la columna del
 * dueño y el buscador. Duplicarla en dos archivos casi iguales sería garantizar
 * que se desincronicen — y el backend ya acota la consulta por dueño, así que
 * esta bifurcación es cosmética, no de seguridad.
 */
export function QuoteListPage () {
  const t = useT()
  const { fechaCorta, conMoneda } = useFormato()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const esStaff = hasPermission('quotes.read.all')

  const [busqueda, setBusqueda] = useState('')
  const [borrando, setBorrando] = useState<QuoteRow | null>(null)
  const [error, setError] = useState<string | null>(null)

  const q = useDebounced(busqueda, 300)
  const filtros = q ? { q } : {}
  const query = useQuery({ queryKey: qk.quotes(filtros), queryFn: () => quotesApi.list(filtros) })

  const borrar = useMutation({
    mutationFn: (id: number) => quotesApi.remove(id),
    onSuccess: () => {
      setBorrando(null)
      qc.invalidateQueries({ queryKey: qk.quotesAll })
      setToast(t('quotes.list.deleted'))
    },
    onError: (e) => { setBorrando(null); setError(errorMessage(e)) }
  })

  const filas = query.data?.data || []
  const puedeCrear = hasPermission('quotes.create')

  const nuevo = (
    <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/presupuestos/nuevo')}>
      {t('quotes.new')}
    </Button>
  )

  return (
    <Box>
      <PageHeader title={t('quotes.title')} subtitle={esStaff ? t('quotes.subtitleStaff') : t('quotes.subtitle')}>
        {puedeCrear && nuevo}
      </PageHeader>

      <ErrorAlert error={query.isError ? errorMessage(query.error) : error} onClose={() => setError(null)} />

      {esStaff && (
        <TextField
          size="small" sx={{ mb: 2, width: { xs: '100%', sm: 360 } }}
          label={t('quotes.list.search')}
          value={busqueda} onChange={(e) => setBusqueda(e.target.value)}
        />
      )}

      {!query.isLoading && !filas.length
        ? (
          <EmptyState
            icon={<ReceiptLongIcon />}
            title={esStaff && !q ? t('quotes.list.emptyStaff') : t('quotes.list.empty')}
            action={puedeCrear
              ? <Button variant="contained" startIcon={<AddIcon />} onClick={() => navigate('/presupuestos/nuevo')}>
                  {t('quotes.list.emptyAction')}
                </Button>
              : undefined}
          >
            {t('quotes.subtitle')}
          </EmptyState>
          )
        : (
          <Card>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>{t('quotes.list.number')}</TableCell>
                  <TableCell>{t('quotes.list.name')}</TableCell>
                  {esStaff && <TableCell>{t('quotes.list.owner')}</TableCell>}
                  <TableCell>{t('quotes.list.period')}</TableCell>
                  <TableCell align="right">{t('quotes.list.total')}</TableCell>
                  <TableCell>{t('quotes.list.date')}</TableCell>
                  <TableCell align="right" />
                </TableRow>
              </TableHead>
              <TableBody>
                {filas.map((f) => (
                  <TableRow
                    key={f.id} hover sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(`/presupuestos/${f.id}`)}
                  >
                    <TableCell><Typography variant="body2" fontWeight={500}>{f.number}</Typography></TableCell>
                    <TableCell>{f.title || '—'}</TableCell>
                    {esStaff && (
                      <TableCell>
                        <Typography variant="body2">{f.owner_name || '—'}</Typography>
                        <Typography variant="caption" color="text.secondary">{f.owner_email}</Typography>
                      </TableCell>
                    )}
                    <TableCell>
                      {f.period_count} {t(`quotes.period.${f.period_unit}`, { count: f.period_count })}
                    </TableCell>
                    <TableCell align="right">
                      <Typography variant="body2" fontWeight={500}>{conMoneda(f.period_total, f.currency, f.currency_position)}</Typography>
                    </TableCell>
                    <TableCell>{fechaCorta(f.created_at)}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                      {/* `stopPropagation` en los dos: la fila entera navega al
                          detalle, y sin esto bajar el PDF además cambiaría de
                          pantalla por debajo. */}
                      <Tooltip title={t('quotes.detail.download')}>
                        <IconButton size="small" onClick={(e) => { e.stopPropagation(); quotesApi.downloadPdf(f.id, f.number).catch((err) => setError(errorMessage(err))) }}>
                          <DownloadIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                      <Tooltip title={t('common.actions.delete')}>
                        <IconButton size="small" onClick={(e) => { e.stopPropagation(); setBorrando(f) }}>
                          <DeleteIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          )}

      <ConfirmDialog
        open={Boolean(borrando)}
        title={t('quotes.list.deleteTitle', { number: borrando?.number || '' })}
        confirmLabel={t('common.actions.delete')}
        onClose={() => setBorrando(null)}
        onConfirm={() => borrando && borrar.mutate(borrando.id)}
        loading={borrar.isPending}
        message={t('quotes.list.deleteBody')}
      />
      {toast}
    </Box>
  )
}
