import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Typography, Button, Stack, Dialog, DialogTitle, DialogContent, DialogActions,
  TextField, MenuItem, Chip, useMediaQuery, useTheme, Alert, IconButton, Menu,
  ListItemIcon, InputAdornment, ToggleButton, ToggleButtonGroup,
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
import { usersApi, rolesApi, MAX_PAGE_LIMIT, type UserRow } from '../../../api/endpoints'
import { useAuthStore } from '../../../auth/store'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
import { errorMessage, erroresPorCampo } from '../../../shared/errorMessage'
import { useToast } from '../../../shared/useToast'
import { ErrorAlert } from '../../../shared/ErrorAlert'
import { PageHeader } from '../../../shared/PageHeader'
import { qk } from '../../../shared/queryKeys'
import { CATALOGO_STALE_MS } from '../../../app/queryClient'
import { useT } from '../../../i18n/t'
import { Trans } from '../../../i18n/Trans'
import {
  RuedasDeTiempo, RELOJ_CERO, relojDesdeSegundos, segundosDeReloj, tiempoLegible
} from '../../../shared/Reloj'

const EMPTY_CREATE = { email: '', password: '', full_name: '', role: 'user', status: 'active', minutos: '0' }

/**
 * El diálogo de tiempo arranca en modo «sumar» y con las ruedas en cero.
 *
 * En sumar y no en «poner exacto» a propósito: regalar media hora es la
 * operación de todos los días, y fijar el saldo es la excepción. Que el modo
 * riesgoso —el que puede borrar de un saque el tiempo que alguien compró— pida
 * un clic extra es justamente lo que se busca.
 */
const EMPTY_TIEMPO = { modo: 'sumar' as 'sumar' | 'restar' | 'exacto', reloj: RELOJ_CERO, description: '' }

/** Un cargo trae el nombre de la VM; el resto de los movimientos, no. */

export function UsersPage () {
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
  const [editForm, setEditForm] = useState({ email: '', full_name: '', role: 'user', status: 'active', password: '' })
  const [tiempoUser, setTiempoUser] = useState<UserRow | null>(null)
  const [tiempoForm, setTiempoForm] = useState({ ...EMPTY_TIEMPO })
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
  const canTiempo = hasPermission('billing.manage')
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



  const invalidate = () => qc.invalidateQueries({ queryKey: qk.users })
  const onError = (e: unknown) => setError(errorMessage(e))

  // Cerrar limpia el error: si no, el rechazo de un alta seguia colgado del
  // campo la proxima vez que se abre el diálogo, señalando algo ya corregido.
  const cerrarAlta = () => { setCreateOpen(false); setError(null); setCreateErrores({}) }
  const cerrarEdicion = () => { setEditUser(null); setError(null); setEditErrores({}) }

  const createMutation = useMutation({
    // `credits` viaja como número: el formulario lo guarda como texto para que
    // el campo se pueda vaciar mientras se tipea, pero la API espera number.
    mutationFn: () => usersApi.create({ ...createForm, minutos: Number(createForm.minutos) || 0 }),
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
      return usersApi.update(editUser!.id, body)
    },
    onSuccess: () => { invalidate(); setEditUser(null); setEditErrores({}); setToast(t('users.toast.updated')) },
    onError: (e) => { onError(e); setEditErrores(erroresPorCampo(e)) }
  })
  const tiempoMutation = useMutation({
    mutationFn: () => {
      const segundos = segundosDeReloj(tiempoForm.reloj)
      const description = tiempoForm.description || undefined
      // Los tres modos terminan en la misma ruta, pero el «exacto» manda otro
      // campo: el backend distingue sumar de fijar y lo deja anotado así en la
      // bitácora. Deducirlo allá de un número con signo sería adivinar.
      return usersApi.ajustarTiempo(tiempoUser!.id, tiempoForm.modo === 'exacto'
        ? { segundos_totales: segundos, description }
        : { segundos: tiempoForm.modo === 'restar' ? -segundos : segundos, description })
    },
    onSuccess: (r) => {
      invalidate()
      // El diálogo NO se cierra: el caso normal es mirar el total nuevo y, si
      // hace falta, corregir. Lo que se limpia son las ruedas, para que un
      // segundo clic sin querer no vuelva a regalar lo mismo.
      setTiempoUser((u) => (u ? { ...u, minutos: r.minutos, segundos: r.segundos } : u))
      setTiempoForm((f) => ({ ...f, reloj: RELOJ_CERO }))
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
    setEditForm({ email: u.email, full_name: u.full_name, role: u.role.slug, status: u.status, password: '' })
    setEditUser(u)
    setError(null)
    setEditErrores({})
    setMenuAnchor(null)
  }

  /**
   * Cómo queda el saldo si se aplica lo que hay escrito.
   *
   * Se calcula acá y no en el servidor porque tiene que verse ANTES de apretar:
   * es lo que convierte «restar 3 horas» en «va a quedar en 12 minutos». El piso
   * en cero espeja al backend, que no deja saldo negativo — sin él, la pantalla
   * prometería «-2 h», que no es un estado que exista.
   */
  const quedaEn = (() => {
    const tiene = tiempoUser?.segundos ?? 0
    const pedido = segundosDeReloj(tiempoForm.reloj)
    if (tiempoForm.modo === 'exacto') return pedido
    return Math.max(0, tiempoForm.modo === 'restar' ? tiene - pedido : tiene + pedido)
  })()

  function openTiempo (u: UserRow) {
    setTiempoUser(u)
    setTiempoForm({ ...EMPTY_TIEMPO })
    setError(null)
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
      // El saldo del ciber es TIEMPO, no plata: son minutos enteros y se
      // escriben como tales. Con el formateador de créditos salían «47,000000»,
      // que en una grilla que se lee desde el teléfono es ruido puro.
      field: 'minutos', headerName: t('users.minutes'), width: 110, align: 'right', headerAlign: 'right',
      renderCell: (p) => (
        <Typography variant="body2" color={Number(p.row.minutos) <= 0 ? 'text.secondary' : 'inherit'}>
          {Math.floor(Number(p.row.minutos) || 0)}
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
        {canTiempo && (
          <MenuItem onClick={() => openTiempo(menuUser!)}>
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
            {canTiempo && (
              <TextField label="Minutos de regalo" type="number" fullWidth value={createForm.minutos}
                helperText={t('admin.users.initialTimeHint')}
                onChange={(e) => setCreateForm({ ...createForm, minutos: e.target.value })} />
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
            {canTiempo && (
              <Alert severity="info" icon={<PaymentsIcon fontSize="small" />}>
                <Trans k="admin.users.timeNotice" c={{ b: <b /> }} />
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
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => cerrarEdicion()}>{t('common.actions.cancel')}</Button>
          <Button variant="contained" disabled={updateMutation.isPending}
            onClick={() => { setError(null); setEditErrores({}); updateMutation.mutate() }}>{t('common.actions.save')}</Button>
        </DialogActions>
      </Dialog>

      {/* Tiempo: lo que reemplaza a los créditos.
          Un administrador tiene que poder regalarle minutos a alguien — un
          cliente al que se le cortó la sesión, una prueba, un acuerdo. Va
          auditado, igual que iba el movimiento de saldo: dar tiempo es una
          operación con consecuencia económica y en dos meses «¿por qué esta
          cuenta tenía tres horas?» tiene que tener respuesta. */}
      <Dialog open={Boolean(tiempoUser)} onClose={() => setTiempoUser(null)} fullWidth maxWidth="sm">
        <DialogTitle>{t('admin.time.title', { email: tiempoUser?.email || '' })}</DialogTitle>
        <DialogContent>
          <ErrorAlert error={error} onClose={() => setError(null)} />

          {/* El saldo actual, arriba y en grande. Es el número contra el que se
              decide cuánto dar, y tenerlo a la vista mientras se escribe evita
              el ajuste que se hace dos veces porque no se sabía de cuánto se
              partía. */}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{t('admin.time.nowHas')}</Typography>
          <Typography variant="h5" sx={{ mb: 2, fontWeight: 600 }}>
            {tiempoLegible(tiempoUser?.segundos ?? 0, t('time.nothing'))}
          </Typography>

          <ToggleButtonGroup
            exclusive size="small" fullWidth value={tiempoForm.modo} sx={{ mb: 2 }}
            onChange={(_e, v) => {
              if (!v) return
              // Al pasar a «poner exacto», las ruedas se llenan con lo que la
              // persona TIENE. Es la única forma de que fijar el saldo sea
              // editarlo: con las ruedas en cero, el modo exacto es un botón que
              // borra el tiempo de alguien y nada más.
              setTiempoForm((f) => ({
                ...f, modo: v,
                reloj: v === 'exacto' ? relojDesdeSegundos(tiempoUser?.segundos ?? 0) : RELOJ_CERO
              }))
            }}
          >
            <ToggleButton value="sumar">{t('admin.time.add')}</ToggleButton>
            <ToggleButton value="restar">{t('admin.time.subtract')}</ToggleButton>
            <ToggleButton value="exacto">{t('admin.time.exact')}</ToggleButton>
          </ToggleButtonGroup>

          <RuedasDeTiempo
            valor={tiempoForm.reloj}
            disabled={tiempoMutation.isPending}
            onChange={(reloj) => setTiempoForm({ ...tiempoForm, reloj })}
          />

          {/* Cómo queda, calculado acá y antes de apretar. Es el aviso que
              convierte «restar 3 horas» en «va a quedar en 12 minutos» — que es
              la información con la que uno decide, y la que hace ver el error de
              tipeo antes de cometerlo. */}
          {segundosDeReloj(tiempoForm.reloj) > 0 && (
            <Alert severity={quedaEn < (tiempoUser?.segundos ?? 0) ? 'warning' : 'info'} sx={{ mt: 2 }}>
              <Trans k="admin.time.willBe" c={{ b: <b /> }} v={{ value: tiempoLegible(quedaEn, t('time.nothing')) }} />
            </Alert>
          )}

          <TextField
            fullWidth label={t('admin.time.reason')} sx={{ mt: 2 }} value={tiempoForm.description}
            helperText={t('admin.time.reasonHint')}
            onChange={(e) => setTiempoForm({ ...tiempoForm, description: e.target.value })}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setTiempoUser(null)}>{t('common.actions.close')}</Button>
          <Button
            variant="contained"
            color={tiempoForm.modo === 'sumar' ? 'primary' : 'warning'}
            disabled={tiempoMutation.isPending ||
              // En «exacto» sí se permite el cero: poner a alguien en cero es una
              // operación legítima. En sumar y restar, cero no es nada.
              (tiempoForm.modo !== 'exacto' && segundosDeReloj(tiempoForm.reloj) === 0)}
            onClick={() => { setError(null); tiempoMutation.mutate() }}
          >
            {tiempoMutation.isPending ? t('admin.time.saving') : t('admin.time.apply')}
          </Button>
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
