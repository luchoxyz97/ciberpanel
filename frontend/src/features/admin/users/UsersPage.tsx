import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, Dialog, DialogTitle, DialogContent, DialogActions,
  TextField, MenuItem, Chip, useMediaQuery, useTheme, Alert, IconButton, Menu,
  ListItemIcon, Grid2 as Grid, InputAdornment, Table, TableBody, TableCell, TableRow,
  Switch, FormControlLabel, Checkbox
} from '@mui/material'
import { DataGrid, type GridColDef } from '@mui/x-data-grid'
import AddIcon from '@mui/icons-material/Add'
import MoreVertIcon from '@mui/icons-material/MoreVert'
import EditIcon from '@mui/icons-material/EditOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import PaymentsIcon from '@mui/icons-material/PaymentsOutlined'
import BlockIcon from '@mui/icons-material/BlockOutlined'
import CheckIcon from '@mui/icons-material/CheckCircleOutlined'
import SearchIcon from '@mui/icons-material/SearchOutlined'
import { usersApi, billingApi, rolesApi, MAX_PAGE_LIMIT, type UserRow, type CreditTransaction } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { describeRunway } from '../../billing/runway'
import { useFormato } from '../../../i18n/format'
import { useUnidadDePrecio } from '../../../shared/useUnidadDePrecio'
import { errorMessage, erroresPorCampo } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { PageHeader } from '../../../shared/PageHeader'
import { qk } from '../../../shared/queryKeys'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { useT } from '../../../i18n/t'
import { Trans } from '../../../i18n/Trans'

const EMPTY_CREATE = { email: '', password: '', full_name: '', role: 'user', status: 'active', credits: '0' }
/**
 * `exit_trial` arranca en `false` SIEMPRE, y el default inteligente se aplica al
 * abrir el diálogo (ver el `useEffect` de más abajo). Poner el default acá lo
 * dejaría pegado entre dos usuarios distintos, que es justo el error que
 * habilita una IP pública sin querer.
 */
const EMPTY_CREDITOS = { amount: '', description: '', exit_trial: false }

/** Un cargo trae el nombre de la VM; el resto de los movimientos, no. */
const KIND_LABEL: Record<CreditTransaction['kind'], string> = {
  topup: 'Recarga',
  charge: 'Consumo',
  adjustment: 'Ajuste',
  refund: 'Reembolso'
}

export function UsersPage () {
  const { credito } = useFormato()
  const { etiqueta, precio } = useUnidadDePrecio()
  const t = useT()
  const theme = useTheme()
  const isMobile = useMediaQuery(theme.breakpoints.down('md'))
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const me = useAuthStore((s) => s.user)
  const qc = useQueryClient()

  const [search, setSearch] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState(EMPTY_CREATE)
  const [editUser, setEditUser] = useState<UserRow | null>(null)
  const [editForm, setEditForm] = useState({ email: '', full_name: '', role: 'user', status: 'active', password: '', is_trial: false })
  const [creditsUser, setCreditsUser] = useState<UserRow | null>(null)
  const [creditsForm, setCreditsForm] = useState({ ...EMPTY_CREDITOS })
  const [deleteUser, setDeleteUser] = useState<UserRow | null>(null)
  const [menuAnchor, setMenuAnchor] = useState<null | HTMLElement>(null)
  const [menuUser, setMenuUser] = useState<UserRow | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Los motivos por campo del ultimo rechazo, para colgarlos del TextField que
  // los causo. Se guardan aparte del texto del cartel porque son dos vistas de
  // lo mismo: el cartel dice que fallo, el campo dice donde.
  const [createErrores, setCreateErrores] = useState<Record<string, string>>({})
  const [editErrores, setEditErrores] = useState<Record<string, string>>({})
  const { setToast, toast } = useToast()

  const canWrite = hasPermission('users.write')
  const canDelete = hasPermission('users.delete')
  const canCredits = hasPermission('credits.manage')
  const canMakeAdmin = hasPermission('roles.assign.admin')

  const query = useQuery({ queryKey: qk.users, queryFn: () => usersApi.list({ limit: MAX_PAGE_LIMIT }) })
  const rolesQuery = useQuery({ queryKey: qk.roles, queryFn: rolesApi.list, staleTime: CATALOGO_STALE_MS })

  /**
   * Los roles que este actor puede asignar. Espeja `resolveRole` del backend
   * (`routes/users.js`) en vez de inventar reglas: si el desplegable ofrece algo
   * que allá se rechaza, el usuario se come un 403 después de llenar el
   * formulario. Antes la lista estaba escrita a mano y encima difería entre el
   * alta y la edición: el alta no dejaba crear un Super Administrador y la
   * edición sí lo ofrecía.
   */
  const rolesAsignables = useMemo(() => {
    const todos = rolesQuery.data || []
    return todos
      .filter((r) => (me?.role.slug === 'superadmin') || (me ? r.level < me.role.level : false))
      .filter((r) => r.slug !== 'admin' || canMakeAdmin || me?.role.slug === 'superadmin')
      .sort((a, b) => a.level - b.level)
  }, [rolesQuery.data, me, canMakeAdmin])

  const opcionesDeRol = rolesAsignables.map((r) => (
    <MenuItem key={r.slug} value={r.slug}>{r.name}</MenuItem>
  ))
  const summaryQuery = useQuery({
    queryKey: ['usage', creditsUser?.id],
    queryFn: () => usersApi.usage(creditsUser!.id),
    enabled: Boolean(creditsUser)
  })
  /**
   * Sólo para el default de la casilla «sacar del trial». Misma clave y mismo
   * `staleTime` que usa PlansPage, así que en la práctica sale de caché.
   */
  const billingSettings = useQuery({
    queryKey: qk.billingSettings,
    queryFn: billingApi.settings,
    staleTime: CATALOGO_STALE_MS
  })
  const sinPasarela = billingSettings.data?.topup_mode === 'manual'

  // El default se decide AL ABRIR el diálogo y no en el render: si dependiera
  // del render, tildar o destildar a mano se revertiría solo en el siguiente.
  useEffect(() => {
    if (!creditsUser) return
    setCreditsForm({ ...EMPTY_CREDITOS, exit_trial: sinPasarela && creditsUser.is_trial })
  }, [creditsUser, sinPasarela])

  const ledgerQuery = useQuery({
    queryKey: ['ledger', creditsUser?.id],
    queryFn: () => billingApi.transactions(creditsUser!.id, { limit: 8 }),
    enabled: Boolean(creditsUser)
  })

  const invalidate = () => qc.invalidateQueries({ queryKey: qk.users })
  const onError = (e: unknown) => setError(errorMessage(e))

  // Cerrar limpia el error: si no, el rechazo de un alta seguia colgado del
  // campo la proxima vez que se abre el diálogo, señalando algo ya corregido.
  const cerrarAlta = () => { setCreateOpen(false); setError(null); setCreateErrores({}) }
  const cerrarEdicion = () => { setEditUser(null); setError(null); setEditErrores({}) }

  const createMutation = useMutation({
    // `credits` viaja como número: el formulario lo guarda como texto para que
    // el campo se pueda vaciar mientras se tipea, pero la API espera number.
    mutationFn: () => usersApi.create({ ...createForm, credits: Number(createForm.credits) || 0 }),
    onSuccess: () => {
      invalidate(); setCreateOpen(false); setCreateForm(EMPTY_CREATE); setCreateErrores({}); setToast(t('users.toast.created'))
    },
    onError: (e) => { onError(e); setCreateErrores(erroresPorCampo(e)) }
  })
  const updateMutation = useMutation({
    mutationFn: () => {
      // Solo se mandan los campos con valor: el backend rechaza un PATCH vacío
      // y no queremos pisar la contraseña con una cadena vacía.
      const body: Record<string, unknown> = {
        email: editForm.email, full_name: editForm.full_name, role: editForm.role, status: editForm.status
      }
      if (editForm.password) body.password = editForm.password
      // Solo para cuentas de rol `user`: el trial no aplica a un administrador y
      // el backend rechaza el `true`. Se manda por rol y no por "es otro", que es
      // la misma condición que decide si el interruptor se dibuja.
      if (editForm.role === 'user') body.is_trial = editForm.is_trial
      return usersApi.update(editUser!.id, body)
    },
    onSuccess: () => { invalidate(); setEditUser(null); setEditErrores({}); setToast(t('users.toast.updated')) },
    onError: (e) => { onError(e); setEditErrores(erroresPorCampo(e)) }
  })
  const creditsMutation = useMutation({
    mutationFn: () => billingApi.addCredits(creditsUser!.id, {
      amount: Number(creditsForm.amount),
      description: creditsForm.description || undefined,
      exit_trial: creditsForm.exit_trial || undefined
    }),
    onSuccess: () => {
      invalidate()
      qc.invalidateQueries({ queryKey: ['usage', creditsUser!.id] })
      qc.invalidateQueries({ queryKey: ['ledger', creditsUser!.id] })
      setCreditsForm({ ...EMPTY_CREDITOS })
      setToast(t('users.toast.movementRecorded'))
    },
    onError
  })
  const deleteMutation = useMutation({
    mutationFn: () => usersApi.remove(deleteUser!.id),
    onSuccess: () => { invalidate(); setDeleteUser(null); setToast(t('users.toast.deleted')) },
    onError
  })
  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: number, status: string }) => usersApi.update(id, { status }),
    onSuccess: () => { invalidate(); setToast(t('users.toast.statusUpdated')) },
    onError
  })

  function openEdit (u: UserRow) {
    setEditForm({ email: u.email, full_name: u.full_name, role: u.role.slug, status: u.status, password: '', is_trial: u.is_trial })
    setEditUser(u)
    setError(null)
    setEditErrores({})
    setMenuAnchor(null)
  }

  function openCredits (u: UserRow) {
    setCreditsUser(u)
    // El formulario lo limpia el `useEffect` de `creditsUser`, que además aplica
    // el default de «sacar del trial». Limpiarlo también acá dejaría dos lugares
    // decidiendo lo mismo y uno de los dos se olvidaría del default.
    setMenuAnchor(null)
  }

  const rows = useMemo(() => {
    const all = query.data?.data || []
    if (!search.trim()) return all
    const q = search.toLowerCase()
    return all.filter((u) => u.email.toLowerCase().includes(q) || (u.full_name || '').toLowerCase().includes(q))
  }, [query.data, search])

  const columns: GridColDef<UserRow>[] = useMemo(() => [
    { field: 'email', headerName: t('users.email'), flex: 1, minWidth: 200 },
    { field: 'full_name', headerName: t('users.fullName'), width: 180 },
    { field: 'role', headerName: t('users.role'), width: 150, valueGetter: (_v, row) => row.role?.name },
    {
      field: 'status', headerName: t('users.status'), width: 120,
      renderCell: (p) => (
        <Chip size="small" label={p.value === 'active' ? t('users.statusActive') : t('users.statusSuspended')}
          color={p.value === 'active' ? 'success' : 'error'} variant="outlined" />
      )
    },
    {
      field: 'credits', headerName: t('users.credits'), width: 110, align: 'right', headerAlign: 'right',
      renderCell: (p) => (
        <Typography variant="body2" color={p.row.credits <= 0 ? 'error.main' : 'inherit'}>
          {credito(Number(p.row.credits))}
        </Typography>
      )
    },
    {
      field: 'actions', headerName: '', width: 60, sortable: false, filterable: false,
      align: 'right', headerAlign: 'right',
      renderCell: (p) => (
        <IconButton size="small" onClick={(e) => { setMenuUser(p.row); setMenuAnchor(e.currentTarget) }}>
          <MoreVertIcon fontSize="small" />
        </IconButton>
      )
    }
  ], [])

  return (
    <Box>
      <PageHeader title={t('users.title')}>
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1}>
          <TextField size="small" placeholder={t('users.search')} value={search} onChange={(e) => setSearch(e.target.value)}
            slotProps={{ input: { startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> } }} />
          {canWrite && <Button variant="contained" startIcon={<AddIcon />} onClick={() => setCreateOpen(true)}>{t('users.new')}</Button>}
        </Stack>
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      {/* Un listado que falla se ve idéntico a uno vacío, y así estuvo roto sin
          que se notara: la petición pedía más registros de los que la API
          acepta y devolvía 400. Mostrar el error es lo que evita que vuelva a
          pasar desapercibido. */}
      {query.isError && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {t('users.loadFailed', { reason: errorMessage(query.error, t('users.networkError')) })}
        </Alert>
      )}

      <DataGrid
        rows={rows} columns={columns} loading={query.isLoading} autoHeight disableRowSelectionOnClick
        columnVisibilityModel={isMobile ? { credits: false, full_name: false } : {}}
        sx={{ bgcolor: 'background.paper' }}
        localeText={{ noRowsLabel: query.isError ? t('users.loadFailedShort') : t('users.none') }}
      />

      <Menu anchorEl={menuAnchor} open={Boolean(menuAnchor)} onClose={() => setMenuAnchor(null)}>
        {canWrite && (
          <MenuItem onClick={() => openEdit(menuUser!)}>
            <ListItemIcon><EditIcon fontSize="small" /></ListItemIcon> {t('common.actions.edit')}
          </MenuItem>
        )}
        {canCredits && (
          <MenuItem onClick={() => openCredits(menuUser!)}>
            <ListItemIcon><PaymentsIcon fontSize="small" /></ListItemIcon> {t('users.credits')}
          </MenuItem>
        )}
        {canWrite && menuUser?.id !== me?.id && (
          <MenuItem onClick={() => {
            statusMutation.mutate({ id: menuUser!.id, status: menuUser!.status === 'active' ? 'suspended' : 'active' })
            setMenuAnchor(null)
          }}>
            <ListItemIcon>
              {menuUser?.status === 'active' ? <BlockIcon fontSize="small" /> : <CheckIcon fontSize="small" />}
            </ListItemIcon>
            {menuUser?.status === 'active' ? t('users.suspendAccount') : t('users.reactivateAccount')}
          </MenuItem>
        )}
        {canDelete && menuUser?.id !== me?.id && (
          <MenuItem sx={{ color: 'error.main' }} onClick={() => { setDeleteUser(menuUser); setMenuAnchor(null) }}>
            <ListItemIcon><DeleteIcon fontSize="small" color="error" /></ListItemIcon> {t('common.actions.delete')}
          </MenuItem>
        )}
      </Menu>

      {/* Alta */}
      <Dialog open={createOpen} onClose={() => cerrarAlta()} fullWidth maxWidth="xs">
        <DialogTitle>{t('users.new')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            {/* El cartel va ADENTRO del diálogo. Estaba solo arriba de la grilla,
                o sea detrás del modal: un alta rechazada no mostraba nada y el
                motivo aparecía recién al cancelar. */}
            <ErrorAlert error={error} onClose={() => setError(null)} />
            <TextField label={t('users.email')} type="email" fullWidth value={createForm.email}
              error={Boolean(createErrores.email)} helperText={createErrores.email}
              onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })} />
            <TextField label={t('users.fullName')} fullWidth value={createForm.full_name}
              error={Boolean(createErrores.full_name)} helperText={createErrores.full_name}
              onChange={(e) => setCreateForm({ ...createForm, full_name: e.target.value })} />
            <TextField label={t('users.password')} type="password" fullWidth
              error={Boolean(createErrores.password)}
              helperText={createErrores.password || t('users.passwordMin')}
              value={createForm.password} onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })} />
            <TextField select label={t('users.role')} fullWidth value={createForm.role}
              error={Boolean(createErrores.role)} helperText={createErrores.role}
              onChange={(e) => setCreateForm({ ...createForm, role: e.target.value })}>
              {opcionesDeRol}
            </TextField>
            {canCredits && (
              <TextField label={t('users.initialCredits')} type="number" fullWidth value={createForm.credits}
                helperText={t('users.initialCreditsHint')}
                onChange={(e) => setCreateForm({ ...createForm, credits: e.target.value })} />
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => cerrarAlta()}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={createMutation.isPending}
            onClick={() => { setError(null); setCreateErrores({}); createMutation.mutate() }}>{t('common.actions.create')}</Button>
        </DialogActions>
      </Dialog>

      {/* Edición */}
      <Dialog open={Boolean(editUser)} onClose={() => cerrarEdicion()} fullWidth maxWidth="xs">
        <DialogTitle>{t('users.edit')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ mt: 1 }}>
            <ErrorAlert error={error} onClose={() => setError(null)} />
            <TextField label={t('users.email')} type="email" fullWidth value={editForm.email}
              error={Boolean(editErrores.email)} helperText={editErrores.email}
              onChange={(e) => setEditForm({ ...editForm, email: e.target.value })} />
            <TextField label={t('users.fullName')} fullWidth value={editForm.full_name}
              error={Boolean(editErrores.full_name)} helperText={editErrores.full_name}
              onChange={(e) => setEditForm({ ...editForm, full_name: e.target.value })} />
            <TextField label={t('users.newPassword')} type="password" fullWidth
              error={Boolean(editErrores.password)}
              helperText={editErrores.password || t('users.passwordKeepHint')} value={editForm.password}
              onChange={(e) => setEditForm({ ...editForm, password: e.target.value })} />
            <TextField select label={t('users.role')} fullWidth value={editForm.role}
              error={Boolean(editErrores.role)} helperText={editErrores.role}
              onChange={(e) => setEditForm({ ...editForm, role: e.target.value })}>
              {opcionesDeRol}
            </TextField>
            {canCredits && (
              <Alert severity="info" icon={<PaymentsIcon fontSize="small" />}>
                <Trans k="users.creditsNotice" c={{ b: <b /> }} v={{ credits: t('users.credits') }} />
              </Alert>
            )}
            <TextField select label={t('users.status')} fullWidth value={editForm.status}
              onChange={(e) => setEditForm({ ...editForm, status: e.target.value })}>
              <MenuItem value="active">{t('users.active')}</MenuItem>
              <MenuItem value="suspended">{t('users.suspended')}</MenuItem>
            </TextField>
            {/* Apagarlo es la vía manual para darle una IP pública dedicada a
                quien todavía no pagó por la pasarela. Un pago aprobado lo apaga
                solo, así que acá casi siempre se usa al revés de lo que parece:
                para conceder, no para restringir.

                Solo se dibuja para el rol `user`. La condición es el ROL y no "no
                soy yo", y con eso sola alcanza para los dos casos: un
                administrador no puede marcarse a sí mismo ni marcar a otro. De
                paso queda reactiva dentro del diálogo — cambiar el rol a
                Administrador acá arriba hace desaparecer el interruptor. */}
            {editForm.role === 'user' && (
              <FormControlLabel
                sx={{ alignItems: 'flex-start', ml: 0 }}
                control={
                  <Switch checked={editForm.is_trial}
                    onChange={(e) => setEditForm({ ...editForm, is_trial: e.target.checked })} />
                }
                label={
                  <Box sx={{ pt: 1 }}>
                    <Typography variant="body2">{t('users.trial')}</Typography>
                    <Typography variant="caption" color="text.secondary">{t('users.trialHelp')}</Typography>
                  </Box>
                }
              />
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => cerrarEdicion()}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={updateMutation.isPending}
            onClick={() => { setError(null); setEditErrores({}); updateMutation.mutate() }}>{t('common.actions.save')}</Button>
        </DialogActions>
      </Dialog>

      {/* Créditos */}
      <Dialog open={Boolean(creditsUser)} onClose={() => setCreditsUser(null)} fullWidth maxWidth="sm">
        <DialogTitle>{t('users.creditsOf', { email: creditsUser?.email || '' })}</DialogTitle>
        <DialogContent>
          {summaryQuery.data && (
            <Box sx={{ mb: 2.5 }}>
              {/* Con su signo, a diferencia del panel del usuario: acá es
                  contabilidad, no tranquilidad. La etiqueta va del lado que
                  dicen los ajustes. */}
              <Typography variant="h4" sx={{ fontWeight: 400 }}>
                {summaryQuery.data.currency_position === 'prefix' && (
                  <Typography component="span" variant="body2" color="text.secondary" sx={{ mr: 1 }}>
                    {summaryQuery.data.currency}
                  </Typography>
                )}
                {credito(summaryQuery.data.balance)}
                {summaryQuery.data.currency_position !== 'prefix' && (
                  <Typography component="span" variant="body2" color="text.secondary" sx={{ ml: 1 }}>
                    {summaryQuery.data.currency}
                  </Typography>
                )}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {t('users.burn', { amount: precio(summaryQuery.data.hourly_burn), unit: etiqueta })}
                {summaryQuery.data.runway_hours !== null && <>{t('users.runwayLeft', { runway: describeRunway(summaryQuery.data.runway_hours) })}</>}
              </Typography>
              {/* Acá va el saldo REAL con su signo: esta pantalla es
                  contabilidad. Al usuario se le muestra 0.00 con la deuda al
                  lado, y conviene que quien lo atiende sepa que ve otra cosa. */}
              {summaryQuery.data.balance < 0 && (
                <Typography variant="caption" color="error.main">
                  {t('users.inRed', { amount: credito(Math.abs(summaryQuery.data.balance)) })}
                </Typography>
              )}
            </Box>
          )}

          <Grid container spacing={2} sx={{ mb: 1 }}>
            <Grid size={{ xs: 12, sm: 4 }}>
              <TextField fullWidth type="number" label={t('users.amount')} value={creditsForm.amount}
                helperText={t('users.amountHint')}
                onChange={(e) => setCreditsForm({ ...creditsForm, amount: e.target.value })} />
            </Grid>
            <Grid size={{ xs: 12, sm: 8 }}>
              <TextField fullWidth label={t('users.reason')} value={creditsForm.description}
                helperText={t('users.reasonHint')}
                onChange={(e) => setCreditsForm({ ...creditsForm, description: e.target.value })} />
            </Grid>
          </Grid>
          {/* Sólo si la cuenta ES de prueba: si ya salió, no hay nada que
              apagar y la casilla sería ruido. */}
          {creditsUser?.is_trial && (
            <FormControlLabel
              sx={{ display: 'block', mb: 1 }}
              control={
                <Checkbox
                  checked={creditsForm.exit_trial}
                  // Coherente con `debeSalirDeTrial` del backend: si el monto no
                  // es positivo, el servidor la ignora, así que la interfaz no
                  // puede ofrecer algo que no va a pasar.
                  disabled={Number(creditsForm.amount) <= 0}
                  onChange={(e) => setCreditsForm({ ...creditsForm, exit_trial: e.target.checked })}
                />
              }
              label={
                <>
                  <Typography variant="body2">{t('users.exitTrial')}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    {sinPasarela ? t('users.exitTrialHintManual') : t('users.exitTrialHintGateway')}
                  </Typography>
                </>
              }
            />
          )}

          <Button variant="contained" sx={{ mb: 2 }}
            disabled={!creditsForm.amount || Number(creditsForm.amount) === 0 || creditsMutation.isPending}
            onClick={() => { setError(null); creditsMutation.mutate() }}>
            {t('users.recordMovement')}
          </Button>

          {/* Los últimos movimientos, para poder responder "¿por qué me
              cobraron esto?" sin salir del diálogo. */}
          {Boolean(ledgerQuery.data?.data.length) && (
            <>
              <Typography variant="subtitle2" sx={{ mt: 1, mb: 1 }}>{t('users.lastMovements')}</Typography>
              <Table size="small">
                <TableBody>
                  {ledgerQuery.data!.data.map((t) => (
                    <TableRow key={t.id}>
                      <TableCell sx={{ width: 150 }}>
                        <Typography variant="caption" color="text.secondary">
                          {new Date(t.created_at).toLocaleString()}
                        </Typography>
                      </TableCell>
                      <TableCell>
                        <Typography variant="body2">{t.vm_name || KIND_LABEL[t.kind]}</Typography>
                        <Typography variant="caption" color="text.secondary">{t.description}</Typography>
                      </TableCell>
                      <TableCell align="right">
                        <Typography variant="body2" color={t.amount < 0 ? 'error.main' : 'success.main'}>
                          {t.amount > 0 ? '+' : ''}{credito(t.amount)}
                        </Typography>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setCreditsUser(null)}>{t('common.actions.close')}</Button>
        </DialogActions>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteUser)}
        title={t('users.deleteTitle')}
        confirmText={deleteUser?.email}
        loading={deleteMutation.isPending}
        message={<>{t('users.deleteBody')} <b>{deleteUser?.email}</b>{t('users.deleteVmsFirst')}</>}
        onConfirm={() => deleteMutation.mutate()}
        onClose={() => setDeleteUser(null)}
      />

      {toast}
    </Box>
  )
}
