import { useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Box, Typography, TextField, Stack, Chip, useMediaQuery, useTheme } from '@mui/material'
import { DataGrid, type GridColDef } from '@mui/x-data-grid'
import { auditApi, type AuditEntry } from '../../../api/endpoints'
import { useT } from '../../../i18n/t'

export function AuditPage () {
  const t = useT()
  const theme = useTheme()
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'))
  const [action, setAction] = useState('')
  const [page, setPage] = useState(0)

  // El "Ver registros" del menú de una VM entra acá con ?target=vm&id=N. El
  // filtro se aplica en el servidor, no sobre la página cargada: si se filtrara
  // en el cliente, una VM vieja no mostraría nada porque sus registros están
  // varias páginas atrás.
  const [searchParams, setSearchParams] = useSearchParams()
  const targetType = searchParams.get('target') || undefined
  const targetIdRaw = searchParams.get('id')
  const targetId = targetIdRaw ? Number(targetIdRaw) : undefined

  const query = useQuery({
    queryKey: ['audit', action, targetType, targetId, page],
    queryFn: () => auditApi.list({
      action: action || undefined,
      target_type: targetType,
      target_id: Number.isFinite(targetId) ? targetId : undefined,
      page: page + 1,
      limit: 50
    })
  })

  const columns: GridColDef<AuditEntry>[] = useMemo(() => [
    { field: 'created_at', headerName: t('audit.date'), width: 180, valueFormatter: (v) => new Date(v as string).toLocaleString() },
    { field: 'action', headerName: t('audit.action'), width: 200 },
    { field: 'target_type', headerName: t('audit.target'), width: 130 },
    { field: 'target_id', headerName: 'ID', width: 80 },
    { field: 'source_ip', headerName: t('audit.sourceIp'), width: 140 }
  ], [])

  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={2} sx={{ mb: 2 }}>
        <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
          <Typography variant="h5">{t('audit.title')}</Typography>
          {targetType && (
            <Chip
              size="small"
              label={targetId ? `${targetType} #${targetId}` : targetType}
              onDelete={() => { setPage(0); setSearchParams({}) }}
            />
          )}
        </Stack>
        <TextField label={t('audit.filterByAction')} value={action} onChange={(e) => { setPage(0); setAction(e.target.value) }} />
      </Stack>
      <DataGrid
        rows={query.data?.data || []}
        columns={columns}
        loading={query.isLoading}
        autoHeight
        rowCount={Number(query.data?.meta?.total || 0)}
        paginationMode="server"
        paginationModel={{ page, pageSize: 50 }}
        onPaginationModelChange={(m) => setPage(m.page)}
        pageSizeOptions={[50]}
        columnVisibilityModel={isMobile ? { target_type: false, source_ip: false } : {}}
        disableRowSelectionOnClick
        sx={{ bgcolor: 'background.paper' }}
        localeText={{ noRowsLabel: t('audit.empty') }}
      />
    </Box>
  )
}
