import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Button, Card, Chip, Dialog, DialogActions, DialogContent, DialogTitle,
  InputAdornment, MenuItem, Stack, Table, TableBody, TableCell, TableHead, TableRow,
  TextField, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import SearchIcon from '@mui/icons-material/Search'
import SupportIcon from '@mui/icons-material/SupportAgentOutlined'
import AttachFileIcon from '@mui/icons-material/AttachFile'
import { supportApi, vmsApi, MAX_PAGE_LIMIT, type Ticket, type TicketFiltros } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'
import { PageHeader } from '../../shared/PageHeader'
import { EmptyState } from '../../shared/EmptyState'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { UserAvatar } from '../../shared/UserAvatar'
import { useToast } from '../../shared/useToast'
import { useDebounced } from '../../shared/useDebounced'
import { errorMessage, erroresPorCampo } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { useFormato } from '../../i18n/format'
import { MAX_ADJUNTOS, MAX_MB, ACCEPT_ADJUNTOS, prepararAdjuntos, AdjuntosInvalidos } from './adjuntos'
import { PARAMS } from './deepLink'

const ESTADOS = ['open', 'answered', 'closed'] as const
const PRIORIDADES = ['low', 'normal', 'high', 'urgent'] as const
const CATEGORIAS = ['general', 'billing', 'network', 'vm', 'abuse', 'other'] as const

/** El color del chip por estado. Un ticket abierto tiene que saltar a la vista. */
const COLOR_ESTADO: Record<string, 'warning' | 'success' | 'default'> = {
  open: 'warning',
  answered: 'success',
  closed: 'default'
}

const EMPTY = { subject: '', body: '', category: 'general', priority: 'normal', vm_id: '' }

/**
 * Listado de tickets.
 *
 * La MISMA pantalla sirve para el usuario y para el equipo: quien tiene
 * `support.read.all` ve los de todos y las columnas de dueño. Duplicar la
 * pantalla en dos archivos casi iguales era garantizar que se desincronicen.
 *
 * `soloMios` es lo que la desempata cuando quien mira es las dos cosas. Un
 * superadmin entrando por `/ciber` es un CLIENTE en ese momento —está mirando su
 * compu, su tiempo, su cuenta— y encontrarse ahí la bandeja de todo el mundo,
 * titulada «Tickets de todos los usuarios», es cambiar de producto sin avisar.
 * El marco decide, no el permiso: la misma persona ve una cosa u otra según
 * dónde entró.
 *
 * Y no es sólo el título: el filtro viaja al servidor (`user_id`), así que lo
 * que se lista son de verdad los suyos. Cambiar sólo el encabezado sería
 * mentirle a quien mira.
 */
export function SupportListPage ({ soloMios = false }: { soloMios?: boolean }) {
  const t = useT()
  const { fecha } = useFormato()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  const yo = useAuthStore((s) => s.user)
  const esStaff = hasPermission('support.read.all') && !soloMios

  const [busqueda, setBusqueda] = useState('')
  const [estado, setEstado] = useState<string>('')
  const debounced = useDebounced(busqueda, 300)

  const filtros: TicketFiltros = {
    ...(debounced ? { q: debounced } : {}),
    ...(estado ? { status: estado as TicketFiltros['status'] } : {}),
    // Para quien NO ve todo, el backend ya acota por dueño y este filtro sobra
    // —de hecho lo ignora—. Hace falta justamente en el caso contrario: alguien
    // con `support.read.all` mirando desde `/ciber`.
    ...(soloMios && yo ? { user_id: yo.id } : {}),
    limit: 100
  }

  const query = useQuery({
    queryKey: qk.supportTickets(filtros),
    queryFn: () => supportApi.list(filtros)
  })

  const [abierto, setAbierto] = useState(false)
  const [form, setForm] = useState(EMPTY)
  const [archivos, setArchivos] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)
  const [campos, setCampos] = useState<Record<string, string>>({})

  /**
   * Alta precargada por URL: `/soporte?nuevo=1&categoria=billing&asunto=...`.
   *
   * Lo usa la pantalla de recarga cuando el panel no cobra por pasarela, para
   * que pedir saldo sea un botón y no «escribinos» a secas. El enlace lo arma
   * `deepLink.ts`.
   */
  const [params, setParams] = useSearchParams()

  useEffect(() => {
    if (params.get(PARAMS.nuevo) !== '1') return

    const cat = params.get(PARAMS.categoria) || ''
    setForm({
      ...EMPTY,
      subject: (params.get(PARAMS.asunto) || '').slice(0, 160),
      body: (params.get(PARAMS.cuerpo) || '').slice(0, 4000),
      // Lista blanca contra CATEGORIAS: lo que viene en la URL lo escribe
      // cualquiera, y una categoría inventada la rechaza el zod del backend con
      // un 400 que la persona no puede arreglar desde el formulario.
      category: (CATEGORIAS as readonly string[]).includes(cat) ? cat : 'general'
    })
    setAbierto(true)

    // Se consumen UNA sola vez. Sin esto, cerrar el diálogo y apretar F5 -o el
    // botón «atrás»- reabre un formulario que la persona ya descartó, y
    // `cerrar()` no puede hacer nada al respecto porque los parámetros siguen en
    // la URL. No hay bucle: al volver a correr, el `return` de arriba corta.
    setParams({}, { replace: true })
  }, [params, setParams])

  // Solo para el selector de "¿es sobre una máquina?". Se pide al abrir el
  // diálogo y no al montar la pantalla: la mayoría de las visitas es para leer.
  // La MISMA `queryFn` que el resto del panel, devolviendo el sobre completo.
  //
  // Desenvolverla acá rompía la regla que encabeza `queryKeys.ts` —"la misma
  // clave tiene que traer lo mismo"— y el resultado era el bug: si el usuario
  // pasaba por Máquinas antes que por Soporte, la caché de `qk.vms` ya tenía
  // `{ data, meta }`, este componente leía eso como si fuera el arreglo y
  // reventaba con `.map is not a function`. Con F5 sobre `/soporte` andaba,
  // porque ahí la caché la poblaba esta pantalla.
  const vms = useQuery({
    queryKey: qk.vms,
    queryFn: () => vmsApi.list({ limit: MAX_PAGE_LIMIT }),
    enabled: abierto
  })

  const crear = useMutation({
    mutationFn: async () => {
      const attachments = await prepararAdjuntos(archivos)
      return supportApi.create({
        subject: form.subject.trim(),
        body: form.body.trim(),
        category: form.category,
        priority: form.priority,
        vm_id: form.vm_id ? Number(form.vm_id) : null,
        attachments
      })
    },
    onSuccess: (ticket) => {
      cerrar()
      qc.invalidateQueries({ queryKey: qk.supportTicketsAll })
      setToast(t('support.new.created'))
      // Relativo y no `/soporte/...`: esta MISMA pantalla se monta en dos
      // lugares —dentro del panel y bajo `/ciber` para el cliente— y una ruta
      // absoluta mandaría al cliente al panel, donde `SoloAdministracion` lo
      // rebota. React Router resuelve contra la ruta actual, así que la misma
      // línea sirve para los dos marcos.
      navigate(String(ticket.id))
    },
    onError: (e) => {
      if (e instanceof AdjuntosInvalidos) {
        const clave = e.motivo === 'muchos'
          ? t('support.attach.tooMany', { max: MAX_ADJUNTOS })
          : e.motivo === 'pesados'
            ? t('support.attach.tooHeavy', { mb: MAX_MB })
            : t('support.attach.badType')
        setError(clave)
        return
      }
      setError(errorMessage(e))
      setCampos(erroresPorCampo(e))
    }
  })

  function cerrar () {
    setAbierto(false)
    setForm(EMPTY)
    setArchivos([])
    setError(null)
    setCampos({})
  }

  const tickets = query.data?.data || []

  return (
    <Box>
      <PageHeader
        title={esStaff ? t('support.inbox.title') : t('support.title')}
        subtitle={esStaff ? t('support.inbox.subtitle') : t('support.subtitle')}
      >
        {/* `alignItems="center"`: sin eso el Stack en fila estira los hijos a lo
            alto (`stretch` es el default), y el botón salía tan alto como la
            fila entera. Y `flexShrink: 0` + `nowrap` en el botón, porque al
            angostarse la etiqueta se partía en dos renglones y lo dejaba más
            alto que ancho. */}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems={{ xs: 'stretch', sm: 'center' }}>
          <TextField
            size="small"
            placeholder={t('support.list.search')}
            value={busqueda}
            onChange={(e) => setBusqueda(e.target.value)}
            InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon fontSize="small" /></InputAdornment> }}
          />
          <TextField
            size="small" select value={estado} onChange={(e) => setEstado(e.target.value)}
            sx={{ minWidth: 150 }}
          >
            <MenuItem value="">{t('admin.texts.filterAll')}</MenuItem>
            {ESTADOS.map((s) => <MenuItem key={s} value={s}>{t(`support.status.${s}`)}</MenuItem>)}
          </TextField>
          <Button
            variant="contained" startIcon={<AddIcon />} onClick={() => setAbierto(true)}
            sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}
          >
            {t('support.list.new')}
          </Button>
        </Stack>
      </PageHeader>

      <ErrorAlert error={query.isError ? errorMessage(query.error) : null} />

      {!query.isLoading && !tickets.length
        ? (
          <EmptyState
            icon={<SupportIcon color="disabled" sx={{ fontSize: 48 }} />}
            title={esStaff ? t('support.list.emptyAdmin') : t('support.list.empty')}
            action={!esStaff
              ? <Button variant="contained" startIcon={<AddIcon />} sx={{ whiteSpace: 'nowrap' }}
                  onClick={() => setAbierto(true)}>{t('support.list.new')}</Button>
              : undefined}
          >
            {!esStaff && t('support.list.emptyHint')}
          </EmptyState>
          )
        : (
          <Card>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>#</TableCell>
                  <TableCell>{t('support.new.subject')}</TableCell>
                  {esStaff && <TableCell>{t('support.list.from')}</TableCell>}
                  <TableCell>{t('support.new.category')}</TableCell>
                  <TableCell>{t('support.new.priority')}</TableCell>
                  <TableCell>{t('common.form.name')}</TableCell>
                  <TableCell>{t('support.list.updated')}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {tickets.map((ticket: Ticket) => (
                  <TableRow
                    key={ticket.id} hover sx={{ cursor: 'pointer' }}
                    onClick={() => navigate(String(ticket.id))}
                  >
                    <TableCell>{ticket.id}</TableCell>
                    <TableCell>{ticket.subject}</TableCell>
                    {esStaff && (
                      <TableCell>
                        <Stack direction="row" spacing={1} alignItems="center">
                          <UserAvatar
                            name={ticket.user_name} email={ticket.user_email}
                            avatarKey={ticket.user_avatar_key} size={24}
                          />
                          <span>{ticket.user_email}</span>
                        </Stack>
                      </TableCell>
                    )}
                    <TableCell>{t(`support.category.${ticket.category}`)}</TableCell>
                    <TableCell>{t(`support.priority.${ticket.priority}`)}</TableCell>
                    <TableCell>
                      <Chip size="small" label={t(`support.status.${ticket.status}`)} color={COLOR_ESTADO[ticket.status]} />
                    </TableCell>
                    <TableCell>{fecha(ticket.last_message_at)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
          )}

      <Dialog open={abierto} onClose={cerrar} fullWidth maxWidth="sm">
        <DialogTitle>{t('support.new.title')}</DialogTitle>
        <DialogContent>
          <Stack spacing={2.5} sx={{ pt: 1 }}>
            <ErrorAlert error={error} onClose={() => setError(null)} />

            <TextField
              label={t('support.new.subject')} value={form.subject}
              onChange={(e) => setForm({ ...form, subject: e.target.value })}
              error={Boolean(campos.subject)} helperText={campos.subject || t('support.new.subjectHint')}
              autoFocus
            />

            <TextField
              label={t('support.new.body')} value={form.body} multiline minRows={5}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
              error={Boolean(campos.body)} helperText={campos.body || t('support.new.bodyHint')}
            />

            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                select fullWidth label={t('support.new.category')} value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
              >
                {CATEGORIAS.map((c) => <MenuItem key={c} value={c}>{t(`support.category.${c}`)}</MenuItem>)}
              </TextField>
              <TextField
                select fullWidth label={t('support.new.priority')} value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
              >
                {PRIORIDADES.map((p) => <MenuItem key={p} value={p}>{t(`support.priority.${p}`)}</MenuItem>)}
              </TextField>
            </Stack>

            <TextField
              select label={t('support.new.vm')} value={form.vm_id}
              onChange={(e) => setForm({ ...form, vm_id: e.target.value })}
              error={Boolean(campos.vm_id)} helperText={campos.vm_id}
            >
              <MenuItem value="">{t('support.new.vmNone')}</MenuItem>
              {(vms.data?.data || []).map((vm) => (
                <MenuItem key={vm.id} value={String(vm.id)}>{vm.name}</MenuItem>
              ))}
            </TextField>

            <Box>
              <Button component="label" startIcon={<AttachFileIcon />} size="small">
                {t('support.attach.add')}
                <input
                  hidden type="file" accept={ACCEPT_ADJUNTOS} multiple
                  onChange={(e) => setArchivos(Array.from(e.target.files || []).slice(0, MAX_ADJUNTOS))}
                />
              </Button>
              <Typography variant="caption" display="block" color="text.secondary">
                {archivos.length ? archivos.map((f) => f.name).join(', ') : t('support.attach.hint', { max: MAX_ADJUNTOS, mb: MAX_MB })}
              </Typography>
            </Box>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={cerrar}>{t('common.actions.cancel')}</Button>
          <Button
            variant="contained" onClick={() => crear.mutate()}
            disabled={crear.isPending || !form.subject.trim() || form.body.trim().length < 10}
          >
            {crear.isPending ? t('common.state.sending') : t('support.new.submit')}
          </Button>
        </DialogActions>
      </Dialog>

      {toast}
    </Box>
  )
}
