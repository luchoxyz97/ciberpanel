import { useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Chip, Divider, Grid2 as Grid, IconButton,
  Menu, MenuItem, Stack, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'

import { quotesApi, type QuoteItemInput, type QuoteLinkInput, type QuotePayload, type QuotePeriodo } from '../../api/endpoints'
import { qk } from '../../shared/queryKeys'
import { errorMessage } from '../../shared/errorMessage'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { PageHeader } from '../../shared/PageHeader'
import { useToast } from '../../shared/useToast'
import { useDebounced } from '../../shared/useDebounced'
import { PERIODOS, type Periodo } from '../../shared/constants'
import { useUnidadDePrecio } from '../../shared/useUnidadDePrecio'
import { useT } from '../../i18n/t'
import { COTIZABLES, iconoDe } from './cotizables'
import { Informe } from './Informe'

/**
 * El simulador.
 *
 * La anatomía es la del asistente de alta de VM: formulario a la izquierda e
 * informe pegajoso a la derecha. Es la pantalla que el usuario ya conoce, y
 * cotizar tiene que parecerse a crear.
 *
 * **Los números los calcula el servidor.** Cada cambio dispara un `POST
 * /quotes/preview` con debounce; lo que el panel calcula por su cuenta es sólo
 * el precio de cada tarjeta de plan mientras se elige. Replicar acá las reglas
 * de negocio —la obligación de la red VPN, los permisos, el prorrateo— sería
 * escribirlas dos veces y garantizar que deriven.
 */

const RELACION_VPN = 'vpn_reaches_vm'

/** Una referencia corta y estable para un ítem nuevo dentro del presupuesto. */
function nuevaRef (existentes: QuoteItemInput[]): string {
  let n = existentes.length + 1
  while (existentes.some((i) => i.ref === `i${n}`)) n++
  return `i${n}`
}

export function QuoteBuilderPage () {
  const t = useT()
  const navigate = useNavigate()
  const location = useLocation()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()

  // «Duplicar y editar» llega por el state de la navegación: el presupuesto se
  // lee, se precarga acá y se postea como uno nuevo. Por eso no hay endpoint de
  // duplicado — es el mismo POST con otro cuerpo.
  const precarga = (location.state as { payload?: QuotePayload } | null)?.payload

  const [titulo, setTitulo] = useState(precarga?.title || '')
  const [notas, setNotas] = useState(precarga?.notes || '')
  /**
   * El período arranca en la unidad de venta del panel, no en meses.
   *
   * `null` significa «seguí la unidad del panel» y deja de serlo en cuanto el
   * usuario elige una. Es un tercer estado explícito y no un `useEffect`
   * correctivo por dos motivos opuestos que se anulan de otra forma: `useState`
   * lee su valor inicial UNA sola vez, y ahí `useUnidadDePrecio` puede no tener
   * todavía la respuesta —caería en su fallback `month`, justo lo que se quiere
   * arreglar—; y un efecto que lo corrigiera después pisaría la elección del
   * usuario en cada refetch.
   *
   * Duplicar un presupuesto tiene prioridad y entra como elección explícita: hay
   * que reproducir el documento, no reinterpretarlo. Si no, duplicar uno de 2
   * horas armaría uno de 2 meses.
   */
  const [unidadElegida, setUnidadElegida] = useState<QuotePeriodo | null>(precarga?.period_unit ?? null)
  const { unidad: unidadDelPanel } = useUnidadDePrecio()
  const unidad = unidadElegida ?? unidadDelPanel
  const [cantidad, setCantidad] = useState(precarga?.period_count || 1)
  const [items, setItems] = useState<QuoteItemInput[]>(precarga?.items || [])
  const [links, setLinks] = useState<QuoteLinkInput[]>(precarga?.links || [])
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const [error, setError] = useState<string | null>(null)

  const catalog = useQuery({ queryKey: qk.quotesCatalog, queryFn: quotesApi.catalog, staleTime: 5 * 60_000 })

  const payload: QuotePayload = useMemo(() => ({
    title: titulo || undefined,
    notes: notas || undefined,
    period_unit: unidad,
    period_count: Math.max(1, cantidad),
    items,
    links
  }), [titulo, notas, unidad, cantidad, items, links])

  // Con debounce y `keepPreviousData`: sin lo segundo el informe parpadea en
  // blanco con cada tecla, que es peor que mostrar el número de hace 400 ms.
  const payloadDebounced = useDebounced(payload, 400)
  const preview = useQuery({
    queryKey: qk.quotePreview(payloadDebounced),
    queryFn: () => quotesApi.preview(payloadDebounced),
    enabled: items.length > 0,
    placeholderData: keepPreviousData
  })

  const guardar = useMutation({
    mutationFn: () => quotesApi.create(payload),
    onSuccess: (q) => {
      qc.invalidateQueries({ queryKey: qk.quotesAll })
      setToast(t('quotes.builder.saved'))
      navigate(`/presupuestos/${q.id}`)
    },
    onError: (e) => setError(errorMessage(e))
  })

  // --- Ítems --------------------------------------------------------------

  function agregar (kind: string, enlazarA?: string) {
    if (!catalog.data) return
    const cot = COTIZABLES[kind]
    const ref = nuevaRef(items)
    const nuevo: QuoteItemInput = {
      ref,
      kind,
      label: cot ? cot.nombre(items.filter((i) => i.kind === kind).length + 1) : ref,
      quantity: 1,
      config: cot ? cot.inicial(catalog.data) : {}
    }
    setItems((prev) => [...prev, nuevo])
    // El atajo de «agregar una red y enlazarla»: la red nace ya conectada a la
    // máquina desde la que se pidió, que es lo que el usuario quiso decir.
    if (enlazarA) {
      setLinks((prev) => [...prev, { source_ref: ref, target_ref: enlazarA, relation: RELACION_VPN }])
    }
    setMenu(null)
  }

  function quitar (ref: string) {
    setItems((prev) => prev.filter((i) => i.ref !== ref))
    // Los enlaces del ítem se van con él: si quedaran, apuntarían a algo que ya
    // no está y el backend los descartaría en silencio.
    setLinks((prev) => prev.filter((l) => l.source_ref !== ref && l.target_ref !== ref))
  }

  function duplicar (ref: string) {
    const orig = items.find((i) => i.ref === ref)
    if (!orig) return
    const nuevoRef = nuevaRef(items)
    setItems((prev) => [...prev, { ...orig, ref: nuevoRef, label: `${orig.label}-copia`, config: { ...orig.config } }])
    // La copia hereda los enlaces entrantes del original: duplicar una máquina
    // privada sin sus redes la dejaría inválida de entrada.
    setLinks((prev) => [
      ...prev,
      ...prev.filter((l) => l.target_ref === ref).map((l) => ({ ...l, target_ref: nuevoRef }))
    ])
  }

  function actualizar (ref: string, cambios: Partial<QuoteItemInput>) {
    setItems((prev) => prev.map((i) => (i.ref === ref ? { ...i, ...cambios } : i)))
  }

  /** Reemplaza las redes que alcanzan a una máquina. */
  function setEnlaces (refVm: string, redes: string[]) {
    setLinks((prev) => [
      ...prev.filter((l) => !(l.target_ref === refVm && l.relation === RELACION_VPN)),
      ...redes.map((r) => ({ source_ref: r, target_ref: refVm, relation: RELACION_VPN }))
    ])
  }

  /** Los enlaces de un ítem, en su dirección natural (ver `EditorProps`). */
  function enlacesDe (item: QuoteItemInput): string[] {
    return item.kind === 'vpn_network'
      ? links.filter((l) => l.source_ref === item.ref).map((l) => l.target_ref)
      : links.filter((l) => l.target_ref === item.ref && l.relation === RELACION_VPN).map((l) => l.source_ref)
  }

  const report = preview.data
  const problemasPorRef = new Map((report?.problems || []).filter((p) => p.ref).map((p) => [p.ref as string, p]))
  const puedeGuardar = items.length > 0 && Boolean(report?.valid) && !guardar.isPending

  return (
    <Box>
      <PageHeader title={t('quotes.builder.title')} subtitle={t('quotes.builder.subtitle')} />
      <ErrorAlert error={error || (catalog.isError ? errorMessage(catalog.error) : null)} onClose={() => setError(null)} />

      <Grid container spacing={3}>
        <Grid size={{ xs: 12, lg: 8 }}>
          <Card sx={{ mb: 2 }}>
            <CardContent>
              <Typography variant="subtitle1" fontWeight={500}>{t('quotes.period.title')}</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{t('quotes.period.help')}</Typography>
              <Stack direction="row" spacing={2}>
                <TextField
                  type="number" size="small" label={t('quotes.period.amount')} sx={{ width: 140 }}
                  value={cantidad}
                  onChange={(e) => setCantidad(Math.min(1000, Math.max(1, Number(e.target.value) || 1)))}
                />
                <TextField
                  select size="small" label={t('quotes.period.unit')} sx={{ width: 200 }}
                  value={unidad} onChange={(e) => setUnidadElegida(e.target.value as QuotePeriodo)}
                >
                  {PERIODOS.map((u: Periodo) => (
                    <MenuItem key={u} value={u}>{t(`common.period.${u}`, { count: cantidad })}</MenuItem>
                  ))}
                </TextField>
              </Stack>
            </CardContent>
          </Card>

          <Card>
            <CardContent>
              <Typography variant="subtitle1" fontWeight={500} sx={{ mb: 2 }}>{t('quotes.builder.what')}</Typography>

              {items.length === 0 && (
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{t('quotes.builder.empty')}</Typography>
              )}

              <Stack spacing={2}>
                {items.map((item) => {
                  const cot = COTIZABLES[item.kind]
                  const problema = problemasPorRef.get(item.ref)
                  const kindInfo = catalog.data?.kinds.find((k) => k.kind === item.kind)
                  return (
                    <Card key={item.ref} variant="outlined" sx={{ borderColor: problema ? 'error.main' : undefined }}>
                      <CardContent>
                        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1.5 }}>
                          {iconoDe(item.kind)}
                          <TextField
                            variant="standard" size="small" sx={{ flex: 1 }}
                            label={t('quotes.builder.itemLabel')}
                            value={item.label || ''}
                            onChange={(e) => actualizar(item.ref, { label: e.target.value.slice(0, 120) })}
                          />
                          <TextField
                            type="number" variant="standard" size="small" sx={{ width: 80 }}
                            label={t('quotes.builder.quantity')}
                            value={item.quantity ?? 1}
                            onChange={(e) => actualizar(item.ref, { quantity: Math.min(100, Math.max(1, Number(e.target.value) || 1)) })}
                          />
                          <Tooltip title={t('quotes.builder.duplicate')}>
                            <IconButton size="small" onClick={() => duplicar(item.ref)}><ContentCopyIcon fontSize="small" /></IconButton>
                          </Tooltip>
                          <Tooltip title={t('quotes.builder.remove')}>
                            <IconButton size="small" onClick={() => quitar(item.ref)}><DeleteIcon fontSize="small" /></IconButton>
                          </Tooltip>
                        </Stack>

                        {cot && catalog.data
                          ? (
                            <cot.Editor
                              item={item}
                              catalog={catalog.data}
                              unidad={unidad}
                              customAllowed={Boolean(kindInfo?.custom_allowed)}
                              items={items}
                              enlazados={enlacesDe(item)}
                              onChange={(config) => actualizar(item.ref, { config })}
                              onEnlaces={(refs) => setEnlaces(item.ref, refs)}
                              onCrearRedYEnlazar={() => agregar('vpn_network', item.ref)}
                            />
                            )
                          // Un concepto registrado en el backend al que todavía no
                          // se le escribió el formulario: se dice, no se rompe.
                          : <Alert severity="info">{t('quotes.builder.noEditor')}</Alert>}

                        {problema && (
                          <Alert severity="error" sx={{ mt: 1.5 }}>{t(problema.key, problema.vars)}</Alert>
                        )}
                      </CardContent>
                    </Card>
                  )
                })}
              </Stack>

              <Button startIcon={<AddIcon />} sx={{ mt: 2 }} onClick={(e) => setMenu(e.currentTarget)}>
                {t('quotes.builder.add')}
              </Button>
              <Menu anchorEl={menu} open={Boolean(menu)} onClose={() => setMenu(null)}>
                {catalog.data?.kinds.map((k) => (
                  <MenuItem key={k.kind} disabled={!k.allowed} onClick={() => agregar(k.kind)}>
                    <Stack direction="row" spacing={1} alignItems="center">
                      {iconoDe(k.kind)}
                      <span>{t(k.title_key)}</span>
                    </Stack>
                  </MenuItem>
                ))}
              </Menu>

              <Divider sx={{ my: 2.5 }} />

              <Stack spacing={2}>
                <TextField
                  size="small" fullWidth label={t('quotes.builder.quoteTitle')}
                  placeholder={t('quotes.builder.quoteTitlePlaceholder')}
                  value={titulo} onChange={(e) => setTitulo(e.target.value.slice(0, 120))}
                />
                <TextField
                  size="small" fullWidth multiline minRows={2} label={t('quotes.builder.notes')}
                  value={notas} onChange={(e) => setNotas(e.target.value.slice(0, 2000))}
                />
              </Stack>
            </CardContent>
          </Card>

          <Stack direction="row" spacing={1} sx={{ mt: 2 }} alignItems="center">
            <Button variant="contained" disabled={!puedeGuardar} onClick={() => { setError(null); guardar.mutate() }}>
              {t('quotes.builder.save')}
            </Button>
            <Button onClick={() => navigate('/presupuestos')}>{t('common.actions.cancel')}</Button>
            {items.length > 0 && report && !report.valid && (
              <Typography variant="caption" color="error.main">{t('quotes.builder.fixProblems')}</Typography>
            )}
          </Stack>
        </Grid>

        <Grid size={{ xs: 12, lg: 4 }}>
          <Card sx={{ position: { lg: 'sticky' }, top: { lg: 88 } }}>
            <CardContent>
              <Stack direction="row" alignItems="center" spacing={1} sx={{ mb: 2 }}>
                <Typography variant="subtitle1" fontWeight={500}>{t('quotes.report.title')}</Typography>
                {preview.isFetching && <Chip size="small" label="…" />}
              </Stack>
              {report
                ? <Informe report={report} />
                : <Typography variant="body2" color="text.secondary">{t('quotes.report.empty')}</Typography>}
            </CardContent>
          </Card>
        </Grid>
      </Grid>
      {toast}
    </Box>
  )
}
