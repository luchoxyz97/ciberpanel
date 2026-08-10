import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Button, Card, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  FormControlLabel, IconButton, Stack, Switch, Table, TableBody, TableCell,
  TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import EditIcon from '@mui/icons-material/EditOutlined'
import CasinoIcon from '@mui/icons-material/CasinoOutlined'
import RedeemIcon from '@mui/icons-material/RedeemOutlined'
import { promoCodesApi, type PromoCode } from '../../../api/endpoints'
import { qk } from '../../../shared/queryKeys'
import { PageHeader } from '../../../shared/PageHeader'
import { EmptyState } from '../../../shared/EmptyState'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { useToast } from '../../../shared/useToast'
import { errorMessage, erroresPorCampo } from '../../../shared/errorMessage'
import { useT } from '../../../i18n/t'
import { useFormato } from '../../../i18n/format'

/** Un `Date` a `YYYY-MM-DDTHH:mm` en hora local, que es lo que pide `datetime-local`. */
function paraDatetimeLocal (d: Date): string {
  const dosDigitos = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${dosDigitos(d.getMonth() + 1)}-${dosDigitos(d.getDate())}` +
    `T${dosDigitos(d.getHours())}:${dosDigitos(d.getMinutes())}`
}

// `max_uses_per_user` arranca en 1 y no vacío: es como se comportaban todos los
// códigos antes de que el campo existiera, así que crear uno sin tocarlo no
// cambia nada. Vaciarlo (o poner 0) es lo que lo abre.
const EMPTY = { code: '', credits: '', description: '', max_uses: '', max_uses_per_user: '1', expires_at: '', enabled: true }

export function PromoCodesPage () {
  const t = useT()
  const { fechaCorta, credito } = useFormato()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()

  const query = useQuery({ queryKey: qk.promoCodes, queryFn: promoCodesApi.list })

  const [editando, setEditando] = useState<PromoCode | null>(null)
  const [creando, setCreando] = useState(false)
  const [borrando, setBorrando] = useState<PromoCode | null>(null)
  const [form, setForm] = useState(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const [campos, setCampos] = useState<Record<string, string>>({})

  const dialogAbierto = creando || Boolean(editando)
  const invalidar = () => qc.invalidateQueries({ queryKey: qk.promoCodes })

  const onError = (e: unknown) => { setError(errorMessage(e)); setCampos(erroresPorCampo(e)) }

  const guardar = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        credits: Number(form.credits),
        description: form.description.trim() || null,
        enabled: form.enabled,
        // Vacío significa "sin límite", y eso se manda como `null` EXPLÍCITO:
        // omitir el campo querría decir "no lo cambies", así que un tope puesto
        // antes no se podría sacar nunca. Un 0 tecleado va tal cual y el backend
        // lo normaliza a `null`, que quiere decir lo mismo.
        max_uses: form.max_uses === '' ? null : Number(form.max_uses),
        max_uses_per_user: form.max_uses_per_user === '' ? null : Number(form.max_uses_per_user),
        expires_at: form.expires_at ? new Date(form.expires_at).toISOString() : null
      }
      if (editando) return promoCodesApi.update(editando.id, body)
      return promoCodesApi.create({ ...body, code: form.code.trim() })
    },
    onSuccess: () => {
      cerrar(); invalidar()
      setToast(editando ? t('admin.promos.updated') : t('admin.promos.created'))
    },
    onError
  })

  const borrar = useMutation({
    mutationFn: (id: number) => promoCodesApi.remove(id),
    onSuccess: () => { setBorrando(null); invalidar(); setToast(t('admin.promos.deleted')) },
    onError
  })

  const sugerir = useMutation({
    mutationFn: () => promoCodesApi.suggest(),
    onSuccess: (r) => setForm((f) => ({ ...f, code: r.code })),
    onError
  })

  function abrirNuevo () {
    setForm(EMPTY); setError(null); setCampos({}); setCreando(true)
  }

  function abrirEdicion (p: PromoCode) {
    setForm({
      code: p.code,
      credits: String(p.credits),
      description: p.description || '',
      max_uses: p.max_uses === null ? '' : String(p.max_uses),
      max_uses_per_user: p.max_uses_per_user === null ? '' : String(p.max_uses_per_user),
      // `datetime-local` quiere `YYYY-MM-DDTHH:mm` sin zona, y esa hora tiene
      // que ser LOCAL: es el inverso exacto del `new Date(form.expires_at)` de
      // arriba, que interpreta lo tecleado como local. Con `toISOString()` se
      // pintaba el UTC en un campo local y el vencimiento se veía tres horas
      // corrido cada vez que se abría a editar.
      expires_at: p.expires_at ? paraDatetimeLocal(new Date(p.expires_at)) : '',
      enabled: p.enabled
    })
    setError(null); setCampos({}); setEditando(p)
  }

  function cerrar () {
    setCreando(false); setEditando(null); setForm(EMPTY); setError(null); setCampos({})
  }

  const codigos = query.data || []

  return (
    <Box>
      <PageHeader title={t('admin.promos.title')} subtitle={t('admin.promos.subtitle')}>
        <Button variant="contained" startIcon={<AddIcon />} onClick={abrirNuevo}>
          {t('admin.promos.new')}
        </Button>
      </PageHeader>

      <ErrorAlert error={query.isError ? errorMessage(query.error) : error} onClose={() => setError(null)} />

      {!query.isLoading && !codigos.length
        ? (
          <EmptyState
            icon={<RedeemIcon color="disabled" sx={{ fontSize: 48 }} />}
            title={t('admin.promos.empty')}
            action={<Button variant="contained" startIcon={<AddIcon />} onClick={abrirNuevo}>{t('admin.promos.new')}</Button>}
          >
            {t('admin.promos.emptyHint')}
          </EmptyState>
          )
        : (
          <Card>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>{t('admin.promos.code')}</TableCell>
                  <TableCell>{t('admin.promos.credits')}</TableCell>
                  <TableCell>{t('admin.promos.uses')}</TableCell>
                  <TableCell>{t('admin.promos.expiresAt')}</TableCell>
                  <TableCell>{t('admin.promos.description')}</TableCell>
                  <TableCell align="right" />
                </TableRow>
              </TableHead>
              <TableBody>
                {codigos.map((p) => {
                  const vencido = Boolean(p.expires_at && new Date(p.expires_at) < new Date())
                  return (
                    <TableRow key={p.id} hover>
                      <TableCell>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <Typography variant="body2" sx={{ fontFamily: 'monospace', fontWeight: 600 }}>{p.code}</Typography>
                          {!p.enabled && <Chip size="small" label={t('common.state.none')} />}
                          {p.agotado && <Chip size="small" color="default" label={t('admin.promos.exhausted')} />}
                          {vencido && <Chip size="small" color="default" label={t('admin.promos.expired')} />}
                        </Stack>
                      </TableCell>
                      {/* `credito` y no `monto`: son CRÉDITOS, y el formateador de
                          pesos los redondeaba a dos decimales. Un cupón de 0,126028
                          se leía "0,13" acá y "0,126028" en el saldo que acreditaba. */}
                      <TableCell>{credito(p.credits)}</TableCell>
                      <TableCell>
                        {p.uses_count} / {p.max_uses === null ? '∞' : p.max_uses}
                        {/* El tope por cuenta debajo del global: son dos límites
                            distintos y confundirlos es leer mal la campaña. */}
                        <Typography variant="caption" color="text.secondary" display="block">
                          {t('admin.promos.perUserShort')}: {p.max_uses_per_user === null ? '∞' : p.max_uses_per_user}
                        </Typography>
                      </TableCell>
                      <TableCell>{p.expires_at ? fechaCorta(p.expires_at) : '—'}</TableCell>
                      <TableCell>{p.description || '—'}</TableCell>
                      <TableCell align="right">
                        <Tooltip title={t('common.actions.edit')}>
                          <IconButton size="small" onClick={() => abrirEdicion(p)}><EditIcon fontSize="small" /></IconButton>
                        </Tooltip>
                        <Tooltip title={t('common.actions.delete')}>
                          <IconButton size="small" onClick={() => setBorrando(p)}><DeleteIcon fontSize="small" /></IconButton>
                        </Tooltip>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </Card>
          )}

      <Dialog open={dialogAbierto} onClose={cerrar} fullWidth maxWidth="sm">
        <DialogTitle>{editando ? t('common.actions.edit') : t('admin.promos.new')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <ErrorAlert error={error} onClose={() => setError(null)} />

            <Stack direction="row" spacing={1} alignItems="flex-start">
              <TextField
                fullWidth label={t('admin.promos.code')} value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })}
                // El código no se edita: puede estar impreso o publicado, y
                // cambiarlo dejaría muerto lo que la gente tiene anotado.
                disabled={Boolean(editando)}
                error={Boolean(campos.code)}
                helperText={campos.code || (editando ? t('admin.promos.codeLocked') : undefined)}
                inputProps={{ style: { textTransform: 'uppercase', fontFamily: 'monospace' } }}
              />
              {!editando && (
                <Button onClick={() => sugerir.mutate()} startIcon={<CasinoIcon />} sx={{ mt: 0.5 }}>
                  {t('admin.promos.suggest')}
                </Button>
              )}
            </Stack>

            <TextField
              label={t('admin.promos.credits')} type="number" value={form.credits}
              onChange={(e) => setForm({ ...form, credits: e.target.value })}
              error={Boolean(campos.credits)} helperText={campos.credits}
              inputProps={{ step: '0.000001', min: '0' }}
            />

            <TextField
              label={t('admin.promos.description')} value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              helperText={t('admin.promos.descriptionHint')}
            />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              {/* `min: 0` en los dos: el 0 ahora es una respuesta válida y
                  significa lo mismo que dejarlo vacío. */}
              <TextField
                fullWidth label={t('admin.promos.maxUses')} type="number" value={form.max_uses}
                onChange={(e) => setForm({ ...form, max_uses: e.target.value })}
                helperText={t('admin.promos.maxUsesHint')}
                inputProps={{ min: '0', step: '1' }}
              />
              <TextField
                fullWidth label={t('admin.promos.maxUsesPerUser')} type="number" value={form.max_uses_per_user}
                onChange={(e) => setForm({ ...form, max_uses_per_user: e.target.value })}
                helperText={t('admin.promos.maxUsesPerUserHint')}
                inputProps={{ min: '0', step: '1' }}
              />
              <TextField
                fullWidth label={t('admin.promos.expiresAt')} type="datetime-local" value={form.expires_at}
                onChange={(e) => setForm({ ...form, expires_at: e.target.value })}
                helperText={t('admin.promos.expiresHint')}
                InputLabelProps={{ shrink: true }}
              />
            </Stack>

            <FormControlLabel
              control={<Switch checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />}
              label={t('admin.promos.enabled')}
            />
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={cerrar}>{t('common.actions.cancel')}</Button>
          <Button
            variant="contained" onClick={() => guardar.mutate()}
            disabled={guardar.isPending || !form.credits || (!editando && !form.code.trim())}
          >
            {t('common.actions.save')}
          </Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(borrando)}
        title={`${t('common.actions.delete')} ${borrando?.code || ''}`}
        message={t('admin.promos.deleteConfirm', { n: borrando?.uses_count ?? 0 })}
        confirmLabel={t('common.actions.delete')}
        loading={borrar.isPending}
        onConfirm={() => borrando && borrar.mutate(borrando.id)}
        onClose={() => setBorrando(null)}
      />

      {toast}
    </Box>
  )
}
