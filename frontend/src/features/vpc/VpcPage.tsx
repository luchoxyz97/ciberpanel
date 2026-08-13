import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardActionArea, CardContent, Chip, CircularProgress,
  Dialog, DialogActions, DialogContent, DialogTitle, Grid2 as Grid, Stack,
  TextField, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import LanIcon from '@mui/icons-material/LanOutlined'
import { vpcApi } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { EmptyState } from '../../shared/EmptyState'
import { SelectorDeMaquinas } from '../../shared/SelectorDeMaquinas'
import { useToast } from '../../shared/useToast'

/**
 * Las redes internas del usuario.
 *
 * Esta pantalla tiene un trabajo que la de VPN no tiene: **explicar el
 * default**. «VPN» ya significa algo para quien llega; «red interna» no, y sobre
 * todo nadie llega sabiendo que sus máquinas NO se ven entre sí. Quien venga
 * acá lo va a hacer después de no poder hacer ping entre dos servidores propios,
 * así que el subtítulo y el estado vacío tienen que contestar eso antes de que
 * lo pregunte.
 *
 * Por eso también se marca en amarillo la red con menos de dos máquinas: una
 * red de un solo miembro no habilita ni un paquete, y desde afuera se ve igual
 * que una que funciona.
 */
export function VpcPage () {
  const t = useT()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const canManage = hasPermission('vpc.manage.own') || hasPermission('vpc.manage.all')

  const [open, setOpen] = useState(false)
  const [nombre, setNombre] = useState('')
  const [maquinas, setMaquinas] = useState<number[]>([])
  const [error, setError] = useState<string | null>(null)
  const { setToast, toast } = useToast()

  const query = useQuery({ queryKey: qk.vpcNetworks, queryFn: () => vpcApi.listNetworks() })

  const crear = useMutation({
    mutationFn: () => vpcApi.createNetwork({ name: nombre.trim(), vm_ids: maquinas }),
    onSuccess: (red) => {
      qc.invalidateQueries({ queryKey: qk.vpcNetworks })
      setOpen(false)
      setNombre('')
      setMaquinas([])
      setToast(t('vpc.toast.created'))
      navigate(`/redes-internas/${red.id}`)
    },
    onError: (e) => setError(errorMessage(e))
  })

  const redes = query.data || []

  return (
    <Box>
      <PageHeader title={t('vpc.title')} subtitle={t('vpc.subtitle')}>
        {canManage && (
          <Button variant="contained" startIcon={<AddIcon />} onClick={() => { setError(null); setOpen(true) }}>
            {t('vpc.new')}
          </Button>
        )}
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {query.isLoading && (
        <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}><CircularProgress /></Box>
      )}

      {!query.isLoading && redes.length === 0 && (
        <EmptyState
          icon={<LanIcon />}
          title={t('vpc.empty')}
          action={canManage
            ? <Button variant="contained" startIcon={<AddIcon />} onClick={() => setOpen(true)}>{t('vpc.new')}</Button>
            : undefined}
        >
          {t('vpc.emptyHint')}
        </EmptyState>
      )}

      <Grid container spacing={2}>
        {redes.map((red) => (
          <Grid size={{ xs: 12, sm: 6, md: 4 }} key={red.id}>
            <Card variant="outlined" sx={{ height: '100%', opacity: red.enabled ? 1 : 0.6 }}>
              <CardActionArea onClick={() => navigate(`/redes-internas/${red.id}`)} sx={{ height: '100%' }}>
                <CardContent>
                  <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }} flexWrap="wrap" useFlexGap>
                    <LanIcon fontSize="small" color="action" />
                    <Typography variant="subtitle1" fontWeight={600} sx={{ minWidth: 0, wordBreak: 'break-word' }}>
                      {red.name}
                    </Typography>
                    {!red.enabled && <Chip size="small" color="default" label={t('vpc.disabled')} />}
                  </Stack>
                  {/* Con menos de dos máquinas la red existe y no hace nada. Es
                      exactamente el estado en el que alguien cree haberlo
                      resuelto y sigue sin conectividad. */}
                  <Typography
                    variant="body2"
                    color={(red.vm_count ?? 0) < 2 ? 'warning.main' : 'text.secondary'}
                  >
                    {(red.vm_count ?? 0) < 2
                      ? t('vpc.needsTwo', { count: red.vm_count ?? 0 })
                      : t('vpc.vmCount', { count: red.vm_count ?? 0 })}
                  </Typography>
                </CardContent>
              </CardActionArea>
            </Card>
          </Grid>
        ))}
      </Grid>

      <Dialog open={open} onClose={() => setOpen(false)} fullWidth maxWidth="sm">
        <DialogTitle>{t('vpc.new')}</DialogTitle>
        <DialogContent>
          <Alert severity="info" sx={{ mb: 2 }}>{t('vpc.dialogHint')}</Alert>
          <TextField
            autoFocus fullWidth label={t('vpc.name')} value={nombre}
            onChange={(e) => setNombre(e.target.value)} sx={{ mb: 2 }}
          />
          <SelectorDeMaquinas
            seleccionadas={maquinas}
            onChange={setMaquinas}
            soloConRedPrivada
            helpKey="vpc.selector.help"
            emptyKey="vpc.selector.noVms"
            noneCheckedKey="vpc.selector.noneChecked"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>{t('common.actions.cancel')}</Button>
          <Button
            variant="contained"
            disabled={!nombre.trim() || crear.isPending}
            onClick={() => crear.mutate()}
          >
            {t('common.actions.create')}
          </Button>
        </DialogActions>
      </Dialog>

      {toast}
    </Box>
  )
}
