import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Checkbox, Chip, Divider, FormControlLabel,
  Link, MenuItem, Stack, TextField, Typography
} from '@mui/material'
import AttachFileIcon from '@mui/icons-material/AttachFile'
import LockIcon from '@mui/icons-material/LockOutlined'
import { apiBlob } from '../../api/client'
import { supportApi, type TicketMessage } from '../../api/endpoints'
import { useAuthStore } from '../../auth/store'
import { qk } from '../../shared/queryKeys'
import { PageHeader } from '../../shared/PageHeader'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { UserAvatar } from '../../shared/UserAvatar'
import { useToast } from '../../shared/useToast'
import { errorMessage } from '../../shared/errorMessage'
import { useT } from '../../i18n/t'
import { useFormato } from '../../i18n/format'
import { MAX_ADJUNTOS, MAX_MB, ACCEPT_ADJUNTOS, prepararAdjuntos, AdjuntosInvalidos } from './adjuntos'
import { iconoDeAdjunto } from './iconoAdjunto'

const PRIORIDADES = ['low', 'normal', 'high', 'urgent'] as const

const COLOR_ESTADO: Record<string, 'warning' | 'success' | 'default'> = {
  open: 'warning', answered: 'success', closed: 'default'
}

/**
 * Un adjunto del hilo: miniatura si es una imagen, tarjeta si es un documento.
 *
 * El archivo se baja por `fetch` autenticado y se muestra desde un object URL:
 * un `<img src>` directo no serviría porque la ruta exige el header
 * Authorization. La URL se revoca al desmontar — sin eso, abrir varios tickets
 * deja un blob por imagen en memoria hasta recargar la página.
 *
 * La bifurcación por `mime_type` es lo que hace falta desde que se aceptan
 * documentos: antes esto renderizaba `<img>` con lo que viniera, así que un PDF
 * salía como una imagen rota. El dato ya viajaba en la respuesta y no se usaba.
 *
 * El documento se ofrece con `download` y no `target="_blank"`: el backend lo
 * sirve con `Content-Disposition: attachment` y una CSP que lo aísla, así que
 * abrirlo en una pestaña dejaría una ventana en blanco antes de la descarga.
 */
function Adjunto ({ ticketId, attId, filename, mime, bytes }: {
  ticketId: number, attId: number, filename: string, mime: string, bytes: number
}) {
  const { bytes: formatearBytes } = useFormato()
  const [url, setUrl] = useState<string | null>(null)
  const esImagen = mime?.startsWith('image/')
  const Icono = iconoDeAdjunto(mime)

  useEffect(() => {
    let creada: string | null = null
    let vigente = true
    apiBlob(supportApi.attachmentPath(ticketId, attId))
      .then((u) => { creada = u; if (vigente) setUrl(u); else URL.revokeObjectURL(u) })
      .catch(() => { /* un adjunto que no carga no puede tumbar el hilo */ })
    return () => { vigente = false; if (creada) URL.revokeObjectURL(creada) }
  }, [ticketId, attId])

  if (!url) return <Chip size="small" icon={<AttachFileIcon />} label={filename} />

  if (esImagen) {
    return (
      <Link href={url} target="_blank" rel="noopener" title={filename}>
        <Box
          component="img" src={url} alt={filename}
          sx={{ maxWidth: 180, maxHeight: 140, borderRadius: 1, border: 1, borderColor: 'divider', display: 'block' }}
        />
      </Link>
    )
  }

  return (
    <Link
      href={url} download={filename} title={filename}
      underline="none" color="inherit"
      sx={{
        display: 'flex', alignItems: 'center', gap: 1,
        maxWidth: 260, px: 1.5, py: 1,
        border: 1, borderColor: 'divider', borderRadius: 1,
        '&:hover': { borderColor: 'primary.main', bgcolor: 'action.hover' }
      }}
    >
      <Icono color="primary" />
      <Box sx={{ minWidth: 0 }}>
        {/* `noWrap` + `minWidth: 0`: sin las dos, un nombre largo estira la
            tarjeta en vez de cortarse con puntos suspensivos. */}
        <Typography variant="body2" noWrap>{filename}</Typography>
        <Typography variant="caption" color="text.secondary">{formatearBytes(bytes)}</Typography>
      </Box>
    </Link>
  )
}

function Mensaje ({ m, ticketId }: { m: TicketMessage, ticketId: number }) {
  const t = useT()
  const { fecha } = useFormato()
  const esStaff = m.author_role === 'staff'

  return (
    <Card
      variant="outlined"
      sx={{
        // La nota interna se distingue de un vistazo: si se viera igual que una
        // respuesta, alguien la escribiría creyendo que le habla al cliente.
        ...(m.internal_note ? { borderColor: 'warning.main', bgcolor: 'action.hover' } : {}),
        ...(esStaff && !m.internal_note ? { borderLeft: 3, borderLeftColor: 'primary.main' } : {})
      }}
    >
      <CardContent>
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mb: 1 }}>
          <UserAvatar name={m.author_name} avatarKey={m.author_avatar_key} size={28} />
          <Typography variant="subtitle2">
            {esStaff ? t('support.author.staff') : (m.author_name || t('support.author.you'))}
          </Typography>
          {m.internal_note && (
            <Chip size="small" color="warning" icon={<LockIcon />} label={t('support.staff.internalNote')} />
          )}
          <Box sx={{ flex: 1 }} />
          <Typography variant="caption" color="text.secondary">{fecha(m.created_at)}</Typography>
        </Stack>

        <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{m.body}</Typography>

        {m.attachments.length > 0 && (
          <Stack direction="row" spacing={1} sx={{ mt: 1.5, flexWrap: 'wrap', gap: 1 }}>
            {m.attachments.map((a) => (
              <Adjunto
                key={a.id} ticketId={ticketId} attId={a.id}
                filename={a.filename} mime={a.mime_type} bytes={a.byte_size}
              />
            ))}
          </Stack>
        )}
      </CardContent>
    </Card>
  )
}

export function SupportTicketPage ({ soloMios = false }: { soloMios?: boolean }) {
  const t = useT()
  const { fecha } = useFormato()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { id } = useParams()
  const ticketId = Number(id)
  const { toast, setToast } = useToast()
  const hasPermission = useAuthStore((s) => s.hasPermission)
  // Igual que en el listado: el MARCO desempata, no el permiso. Un
  // administrador que abre su propio ticket desde `/ciber` está de cliente, y
  // las herramientas del equipo —nota interna, asignar, cambiar prioridad— ahí
  // no van: es otro producto, aunque sea la misma persona y la misma pantalla.
  const esStaff = hasPermission('support.manage') && !soloMios

  const [respuesta, setRespuesta] = useState('')
  const [notaInterna, setNotaInterna] = useState(false)
  const [archivos, setArchivos] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)

  const query = useQuery({
    queryKey: qk.supportTicket(ticketId),
    queryFn: () => supportApi.get(ticketId),
    enabled: Number.isFinite(ticketId)
  })

  /**
   * El hilo scrollea adentro de su caja y arranca abajo, en el mensaje más nuevo.
   *
   * Los mensajes vienen en orden ascendente del backend (`listMessages` ordena
   * por id), así que lo último es lo de abajo: sin esto, un ticket con historia
   * larga abre mostrando el primer mensaje y hay que scrollear hasta el final
   * para leer la respuesta que uno vino a ver.
   *
   * Se posiciona sin animación a propósito: es la ubicación inicial correcta, no
   * un desplazamiento que el usuario deba percibir.
   */
  const hilo = useRef<HTMLDivElement | null>(null)
  const cantidadMensajes = query.data?.messages?.length ?? 0

  useEffect(() => {
    const caja = hilo.current
    if (caja) caja.scrollTop = caja.scrollHeight
  }, [cantidadMensajes])

  const invalidar = () => {
    qc.invalidateQueries({ queryKey: qk.supportTicket(ticketId) })
    qc.invalidateQueries({ queryKey: qk.supportTicketsAll })
  }

  const responder = useMutation({
    mutationFn: async () => {
      const attachments = await prepararAdjuntos(archivos)
      return supportApi.reply(ticketId, { body: respuesta.trim(), internal_note: notaInterna, attachments })
    },
    onSuccess: () => {
      setRespuesta(''); setArchivos([]); setNotaInterna(false)
      invalidar()
      setToast(t('support.detail.sent'))
    },
    onError: (e) => {
      if (e instanceof AdjuntosInvalidos) {
        setError(e.motivo === 'muchos'
          ? t('support.attach.tooMany', { max: MAX_ADJUNTOS })
          : e.motivo === 'pesados' ? t('support.attach.tooHeavy', { mb: MAX_MB }) : t('support.attach.badType'))
        return
      }
      setError(errorMessage(e))
    }
  })

  const actualizar = useMutation({
    mutationFn: (body: Record<string, unknown>) => supportApi.update(ticketId, body),
    onSuccess: () => { invalidar(); setToast(t('support.staff.updated')) },
    onError: (e) => setError(errorMessage(e))
  })

  if (query.isError) {
    return <ErrorAlert error={errorMessage(query.error)} />
  }

  const ticket = query.data
  if (!ticket) return null

  return (
    <Box>
      <PageHeader title={`#${ticket.id} · ${ticket.subject}`} subtitle={fecha(ticket.created_at)}>
        <Stack direction="row" spacing={1.5} alignItems="center">
          <Chip label={t(`support.status.${ticket.status}`)} color={COLOR_ESTADO[ticket.status]} />
          {ticket.status !== 'closed' && (
            <Button onClick={() => actualizar.mutate({ status: 'closed' })} disabled={actualizar.isPending}>
              {t('support.detail.close')}
            </Button>
          )}
          {/* `'..'` y no `/soporte`: la pantalla se monta en dos marcos y la
              ruta absoluta sacaría al cliente de su lado del panel. */}
          <Button onClick={() => navigate('..')}>{t('common.actions.back')}</Button>
        </Stack>
      </PageHeader>

      <ErrorAlert error={error} onClose={() => setError(null)} />

      <Stack spacing={2}>
        <Card variant="outlined">
          <CardContent>
            <Stack direction="row" spacing={3} sx={{ flexWrap: 'wrap', gap: 2 }}>
              <Box>
                <Typography variant="caption" color="text.secondary" display="block">{t('support.new.category')}</Typography>
                <Typography variant="body2">{t(`support.category.${ticket.category}`)}</Typography>
              </Box>
              <Box>
                <Typography variant="caption" color="text.secondary" display="block">{t('support.new.priority')}</Typography>
                {esStaff
                  ? (
                    <TextField
                      select size="small" variant="standard" value={ticket.priority}
                      onChange={(e) => actualizar.mutate({ priority: e.target.value })}
                    >
                      {PRIORIDADES.map((p) => <MenuItem key={p} value={p}>{t(`support.priority.${p}`)}</MenuItem>)}
                    </TextField>
                    )
                  : <Typography variant="body2">{t(`support.priority.${ticket.priority}`)}</Typography>}
              </Box>
              {ticket.vm_name_snapshot && (
                <Box>
                  <Typography variant="caption" color="text.secondary" display="block">{t('support.detail.about')}</Typography>
                  <Typography variant="body2">
                    {ticket.vm_id
                      ? <Link href={`/vms/${ticket.vm_id}`}>{ticket.vm_name_snapshot}</Link>
                      // La VM se borró: el nombre sobrevive gracias al snapshot,
                      // y el enlace ya no lleva a ningún lado.
                      : <>{ticket.vm_name_snapshot} <em>{t('support.detail.vmDeleted')}</em></>}
                  </Typography>
                </Box>
              )}
              {esStaff && ticket.user_email && (
                <Box>
                  <Typography variant="caption" color="text.secondary" display="block">{t('support.detail.openedBy')}</Typography>
                  <Typography variant="body2">{ticket.user_email}</Typography>
                </Box>
              )}
            </Stack>
          </CardContent>
        </Card>

        {/*
          Alto acotado y scroll propio: sin esto la página entera crecía con el
          hilo y el formulario de respuesta terminaba a varias pantallas de
          distancia. El alto va en unidades del viewport y no en píxeles para que
          no quede una ventanita en un monitor grande ni tape el formulario en un
          teléfono. Misma receta que `shared/SelectorDeMaquinas.tsx`.
        */}
        <Box
          ref={hilo}
          sx={{
            maxHeight: { xs: '55vh', md: '60vh' },
            overflowY: 'auto',
            border: 1,
            borderColor: 'divider',
            borderRadius: 1,
            p: 2
          }}
        >
          <Stack spacing={2}>
            {(ticket.messages || []).map((m) => <Mensaje key={m.id} m={m} ticketId={ticket.id} />)}
          </Stack>
        </Box>

        <Divider />

        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="subtitle2">{t('support.detail.reply')}</Typography>

              {ticket.status === 'closed' && (
                <Alert severity="info">{t('support.detail.reopenHint')}</Alert>
              )}

              <TextField
                placeholder={t('support.detail.replyPlaceholder')}
                value={respuesta} multiline minRows={4}
                onChange={(e) => setRespuesta(e.target.value)}
              />

              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
                <Button component="label" startIcon={<AttachFileIcon />} size="small">
                  {t('support.attach.add')}
                  <input
                    hidden type="file" accept={ACCEPT_ADJUNTOS} multiple
                    onChange={(e) => setArchivos(Array.from(e.target.files || []).slice(0, MAX_ADJUNTOS))}
                  />
                </Button>

                {esStaff && (
                  <FormControlLabel
                    control={<Checkbox checked={notaInterna} onChange={(e) => setNotaInterna(e.target.checked)} />}
                    label={
                      <Stack>
                        <Typography variant="body2">{t('support.staff.internalNote')}</Typography>
                        <Typography variant="caption" color="text.secondary">{t('support.staff.internalHint')}</Typography>
                      </Stack>
                    }
                  />
                )}

                <Box sx={{ flex: 1 }} />

                <Button
                  variant="contained" onClick={() => responder.mutate()}
                  disabled={responder.isPending || !respuesta.trim()}
                >
                  {responder.isPending ? t('common.state.sending') : t('support.detail.send')}
                </Button>
              </Stack>

              {archivos.length > 0 && (
                <Typography variant="caption" color="text.secondary">
                  {archivos.map((f) => f.name).join(', ')}
                </Typography>
              )}
            </Stack>
          </CardContent>
        </Card>
      </Stack>

      {toast}
    </Box>
  )
}
