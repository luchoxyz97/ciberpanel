import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Chip, IconButton, Stack, Switch, Table, TableBody, TableCell,
  TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import CasinoIcon from '@mui/icons-material/CasinoOutlined'
import CopyIcon from '@mui/icons-material/ContentCopyOutlined'
import { apiRequest } from '../../../api/client'
import { errorMessage } from '../../../shared/errorMessage'
import { tiempoLegible } from '../../../shared/Reloj'
import { useT } from '../../../i18n/t'

/**
 * Códigos de tiempo.
 *
 * ------------------------------------------------------------------------
 * EL TEXTO NO SE EDITA
 * ------------------------------------------------------------------------
 *
 * Todo lo demás sí —minutos, topes, vencimiento, activo—, pero el código en sí
 * es la única columna de sólo lectura de esta tabla. Puede estar impreso en un
 * volante o dicho por teléfono: cambiarlo deja de funcionar sin que nadie se
 * entere, y el síntoma le llega a quien lo canjea, no a quien lo cambió. Para
 * cambiarlo se crea otro y se apaga este.
 *
 * ------------------------------------------------------------------------
 * «AGOTADO» Y «VENCIDO» LOS RESUELVE EL SERVIDOR
 * ------------------------------------------------------------------------
 *
 * Un código puede estar activo y no servir. Calcularlo acá sería duplicar la
 * regla del backend en el lugar donde una copia se desincroniza — y peor, la
 * pantalla diría que sirve mientras el canje lo rechaza.
 */

interface Codigo {
  id: number
  codigo: string
  minutos: number
  descripcion: string | null
  max_usos: number
  max_usos_por_cuenta: number
  vence_at: string | null
  enabled: boolean
  usos: number
  agotado: boolean
  vencido: boolean
}

const NUEVO = { codigo: '', minutos: '', descripcion: '', max_usos: '0', max_usos_por_cuenta: '1' }

// El mismo alfabeto del backend: sin 0/O ni 1/I/L, que son los que se confunden
// al copiar de un papel. Está acá para poder sugerir sin ida y vuelta al servidor.
const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

function sugerir () {
  const bytes = crypto.getRandomValues(new Uint32Array(8))
  return Array.from(bytes, (b) => ALFABETO[b % ALFABETO.length]).join('')
}

export function CodigosDeTiempo ({ onError }: { onError: (m: string) => void }) {
  const t = useT()
  const qc = useQueryClient()
  const [abierto, setAbierto] = useState(false)
  const [nuevo, setNuevo] = useState({ ...NUEVO })
  const [copiado, setCopiado] = useState<string | null>(null)

  const query = useQuery({
    queryKey: ['codigos'],
    queryFn: () => apiRequest<Codigo[]>('/tiempo/codigos')
  })

  const crear = useMutation({
    mutationFn: () => apiRequest<Codigo>('/tiempo/codigos', {
      method: 'POST',
      body: {
        codigo: nuevo.codigo || undefined,
        minutos: Number(nuevo.minutos),
        descripcion: nuevo.descripcion || undefined,
        max_usos: Number(nuevo.max_usos) || 0,
        max_usos_por_cuenta: Number(nuevo.max_usos_por_cuenta) || 0
      }
    }),
    onSuccess: () => { setNuevo({ ...NUEVO }); setAbierto(false); qc.invalidateQueries({ queryKey: ['codigos'] }) },
    onError: (e) => onError(errorMessage(e, t('admin.codes.createFailed')))
  })

  const guardar = useMutation({
    mutationFn: ({ id, cambios }: { id: number, cambios: Record<string, unknown> }) =>
      apiRequest<Codigo>(`/tiempo/codigos/${id}`, { method: 'PATCH', body: cambios }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['codigos'] }),
    onError: (e) => onError(errorMessage(e, t('admin.codes.saveFailed')))
  })

  function copiar (codigo: string) {
    navigator.clipboard.writeText(codigo).then(() => {
      setCopiado(codigo)
      setTimeout(() => setCopiado(null), 1500)
    }).catch(() => {})
  }

  const puedeCrear = Number(nuevo.minutos) > 0

  return (
    <Box>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography variant="subtitle1">{t('admin.codes.title')}</Typography>
        <Button size="small" startIcon={<AddIcon />} onClick={() => setAbierto((v) => !v)}>
          {t('admin.codes.new')}
        </Button>
      </Stack>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
        {t('admin.codes.subtitle')}
      </Typography>

      {abierto && (
        <Box sx={{ mb: 2, p: 2, borderRadius: 2, bgcolor: 'action.hover' }}>
          <Stack spacing={1.5}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <TextField
                size="small" label={t('admin.codes.code')} value={nuevo.codigo} sx={{ flex: 2 }}
                placeholder={t('admin.codes.suggest')}
                slotProps={{
                  htmlInput: { autoCapitalize: 'characters', autoCorrect: 'off', spellCheck: false },
                  input: {
                    endAdornment: (
                      <Tooltip title={t('admin.codes.suggest')}>
                        <IconButton size="small" onClick={() => setNuevo({ ...nuevo, codigo: sugerir() })}>
                          <CasinoIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    )
                  }
                }}
                onChange={(e) => setNuevo({ ...nuevo, codigo: e.target.value.toUpperCase().replace(/\s+/g, '') })}
              />
              <TextField
                size="small" label={t('admin.codes.minutes')} value={nuevo.minutos} sx={{ flex: 1 }}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                onChange={(e) => setNuevo({ ...nuevo, minutos: e.target.value.replace(/\D/g, '') })}
              />
            </Stack>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
              <TextField
                size="small" label={t('admin.codes.description')} value={nuevo.descripcion} sx={{ flex: 2 }}
                helperText={t('admin.codes.descriptionHint')}
                onChange={(e) => setNuevo({ ...nuevo, descripcion: e.target.value })}
              />
              <TextField
                size="small" label={t('admin.codes.maxUses')} value={nuevo.max_usos} sx={{ flex: 1 }}
                helperText={t('admin.codes.zeroIsNoLimit')}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                onChange={(e) => setNuevo({ ...nuevo, max_usos: e.target.value.replace(/\D/g, '') })}
              />
              <TextField
                size="small" label={t('admin.codes.maxUsesPerAccount')} value={nuevo.max_usos_por_cuenta} sx={{ flex: 1 }}
                helperText={t('admin.codes.zeroIsNoLimit')}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                onChange={(e) => setNuevo({ ...nuevo, max_usos_por_cuenta: e.target.value.replace(/\D/g, '') })}
              />
            </Stack>
            <Stack direction="row" justifyContent="flex-end">
              <Button variant="contained" disabled={!puedeCrear || crear.isPending} onClick={() => crear.mutate()}>
                {t('admin.codes.create')}
              </Button>
            </Stack>
          </Stack>
        </Box>
      )}

      {query.data?.length === 0 && <Alert severity="info">{t('admin.codes.empty')}</Alert>}

      {/* Scrollea: seis columnas no entran en un teléfono sin que la página
          entera se corra de costado. */}
      <Box sx={{ overflowX: 'auto' }}>
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>{t('admin.codes.code')}</TableCell>
              <TableCell align="right">{t('admin.codes.minutes')}</TableCell>
              <TableCell>{t('admin.codes.description')}</TableCell>
              <TableCell align="right">{t('admin.codes.uses')}</TableCell>
              <TableCell align="center">{t('admin.codes.active')}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {(query.data || []).map((c) => (
              <TableRow key={c.id} sx={{ opacity: c.enabled && !c.agotado && !c.vencido ? 1 : 0.55 }}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {/* De sólo lectura, y con un botón de copiar al lado: el código
                      se reparte, así que copiarlo es lo que uno hace con él. */}
                  <Stack direction="row" spacing={0.5} alignItems="center">
                    <Box component="code" sx={{ fontSize: 13, letterSpacing: 0.5 }}>{c.codigo}</Box>
                    <Tooltip title={copiado === c.codigo ? '✓' : t('common.actions.copy')}>
                      <IconButton size="small" onClick={() => copiar(c.codigo)}>
                        <CopyIcon sx={{ fontSize: 15 }} />
                      </IconButton>
                    </Tooltip>
                  </Stack>
                  {c.agotado && <Chip size="small" color="warning" variant="outlined" label={t('admin.codes.exhausted')} />}
                  {c.vencido && <Chip size="small" color="warning" variant="outlined" label={t('admin.codes.expired')} />}
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {tiempoLegible(c.minutos * 60, t('time.nothing'))}
                </TableCell>
                <TableCell sx={{ minWidth: 160 }}>
                  <TextField
                    variant="standard" fullWidth defaultValue={c.descripcion || ''}
                    onBlur={(e) => {
                      if (e.target.value !== (c.descripcion || '')) {
                        guardar.mutate({ id: c.id, cambios: { descripcion: e.target.value || null } })
                      }
                    }}
                  />
                </TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  {c.usos}{c.max_usos > 0 ? ` / ${c.max_usos}` : ''}
                  <Typography variant="caption" color="text.secondary" display="block">
                    {c.max_usos_por_cuenta > 0
                      ? `${c.max_usos_por_cuenta} ${t('admin.codes.maxUsesPerAccount').toLowerCase()}`
                      : t('admin.codes.unlimited')}
                  </Typography>
                </TableCell>
                <TableCell align="center">
                  <Switch
                    size="small" checked={c.enabled} disabled={guardar.isPending}
                    onChange={(e) => guardar.mutate({ id: c.id, cambios: { enabled: e.target.checked } })}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>

      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
        {t('admin.codes.codeLocked')}
      </Typography>
    </Box>
  )
}
