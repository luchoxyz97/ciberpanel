import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Chip, Divider, IconButton, Stack, Switch,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import SaveIcon from '@mui/icons-material/SaveOutlined'
import { apiRequest } from '../../../api/client'
import { errorMessage } from '../../../shared/errorMessage'
import { tiempoLegible } from '../../../shared/Reloj'
import { CodigosDeTiempo } from './CodigosDeTiempo'
import { useT } from '../../../i18n/t'

/**
 * Lo que se vende: los paquetes de tiempo.
 *
 * ------------------------------------------------------------------------
 * ES LO QUE QUEDÓ DE «PLANES»
 * ------------------------------------------------------------------------
 *
 * El panel de hosting tenía una pantalla entera de planes: vCPU, RAM, disco,
 * precio por hora, precio de la IP pública, orden, si un trial podía elegirlo.
 * Doce campos para describir un VPS. Acá la máquina es siempre la misma —el
 * tamaño lo fija la clase de servicio— así que un paquete es sólo **cuánto
 * tiempo** y **cuánto sale**. Tres columnas, y por eso no se ganó una pantalla
 * propia: vive acá, al lado del reparto del hierro, que es la otra perilla con
 * la que se calibra el negocio.
 *
 * ------------------------------------------------------------------------
 * EL PRECIO POR MINUTO NO SE ESCRIBE: SE MUESTRA
 * ------------------------------------------------------------------------
 *
 * Es lo único que hace comparable un paquete con otro, y es exactamente el
 * número que uno quiere ver mientras decide el precio del de tres horas. Se
 * calcula de los otros dos y no se guarda: una tercera columna derivada es una
 * que se desincroniza el día que alguien cambia el precio y se olvida.
 *
 * ------------------------------------------------------------------------
 * NO HAY BOTÓN DE BORRAR
 * ------------------------------------------------------------------------
 *
 * Hay un interruptor. `payments.bloque_id` apunta a estas filas: borrar una
 * dejaría pagos históricos sin poder decir qué se vendió. Apagado desaparece del
 * catálogo del cliente —que es todo lo que se quiere al «borrarlo»— y el
 * historial sigue siendo legible.
 */

interface Bloque {
  id: number
  nombre: string
  minutos: number
  precio: number
  enabled: boolean
  sort_order: number
}

const NUEVO = { nombre: '', minutos: '', precio: '' }

export function PaquetesDeTiempo ({ onError }: { onError: (m: string) => void }) {
  const t = useT()
  const qc = useQueryClient()
  const [nuevo, setNuevo] = useState({ ...NUEVO })
  const [abierto, setAbierto] = useState(false)

  const query = useQuery({
    queryKey: ['bloques', 'todos'],
    queryFn: () => apiRequest<Bloque[]>('/tiempo/bloques/todos')
  })

  const refrescar = () => {
    qc.invalidateQueries({ queryKey: ['bloques'] })
    // También el catálogo que ve el cliente: es la misma tabla leída con otro
    // filtro, y sin esto la pantalla del ciber sigue ofreciendo el precio viejo
    // hasta que alguien recarga.
    qc.invalidateQueries({ queryKey: ['ciber'] })
  }

  const crear = useMutation({
    mutationFn: () => apiRequest<Bloque>('/tiempo/bloques', {
      method: 'POST',
      body: { nombre: nuevo.nombre, minutos: Number(nuevo.minutos), precio: Number(nuevo.precio) }
    }),
    onSuccess: () => { setNuevo({ ...NUEVO }); setAbierto(false); refrescar() },
    onError: (e) => onError(errorMessage(e, t('admin.packs.createFailed')))
  })

  const puedeCrear = nuevo.nombre.trim() !== '' && Number(nuevo.minutos) > 0 && nuevo.precio !== ''

  return (
    <Card variant="outlined" sx={{ mb: 2 }}>
      <CardContent>
        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
          <Typography variant="subtitle1">{t('admin.packs.title')}</Typography>
          <Button size="small" startIcon={<AddIcon />} onClick={() => setAbierto((v) => !v)}>
            {t('admin.packs.new')}
          </Button>
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          {t('admin.packs.subtitle')}
        </Typography>

        {abierto && (
          <Box sx={{ mb: 2, p: 2, borderRadius: 2, bgcolor: 'action.hover' }}>
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} alignItems="flex-start">
              <TextField size="small" label={t('admin.packs.name')} value={nuevo.nombre} sx={{ flex: 2 }}
                placeholder="Una hora"
                onChange={(e) => setNuevo({ ...nuevo, nombre: e.target.value })} />
              <TextField size="small" label={t('admin.packs.minutes')} value={nuevo.minutos} sx={{ flex: 1 }}
                slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                onChange={(e) => setNuevo({ ...nuevo, minutos: e.target.value.replace(/\D/g, '') })} />
              <TextField size="small" label={t('admin.packs.price')} value={nuevo.precio} sx={{ flex: 1 }}
                slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                onChange={(e) => setNuevo({ ...nuevo, precio: e.target.value.replace(/[^\d.]/g, '') })} />
              <Button variant="contained" disabled={!puedeCrear || crear.isPending}
                onClick={() => crear.mutate()} sx={{ flexShrink: 0 }}>
                {t('admin.packs.create')}
              </Button>
            </Stack>
          </Box>
        )}

        {query.data?.length === 0 && (
          <Alert severity="warning">
            {t('admin.packs.empty')}
          </Alert>
        )}

        {/* La tabla scrollea: esto se toca desde el teléfono, y cinco columnas
            no entran en 360 px sin que la página entera se corra de costado. */}
        <Box sx={{ overflowX: 'auto' }}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>{t('admin.packs.name')}</TableCell>
                <TableCell align="right">{t('admin.packs.time')}</TableCell>
                <TableCell align="right">{t('admin.packs.price')}</TableCell>
                <TableCell align="right">{t('admin.packs.perMinute')}</TableCell>
                <TableCell align="center">{t('admin.packs.active')}</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {(query.data || []).map((b) => (
                <FilaDeBloque key={b.id} bloque={b} onError={onError} onSaved={refrescar} />
              ))}
            </TableBody>
          </Table>
        </Box>

        {/* Los códigos van en la MISMA tarjeta que los paquetes, separados por un
            divisor: son las dos formas en que entra tiempo a una cuenta —una se
            vende, la otra se regala— y mirarlas juntas es lo que deja ver si la
            campaña que armaste tiene sentido contra lo que cobrás. */}
        <Divider sx={{ my: 3 }} />
        <CodigosDeTiempo onError={onError} />
      </CardContent>
    </Card>
  )
}

function FilaDeBloque ({ bloque, onError, onSaved }: {
  bloque: Bloque
  onError: (m: string) => void
  onSaved: () => void
}) {
  const t = useT()
  const [form, setForm] = useState({
    nombre: bloque.nombre,
    minutos: String(bloque.minutos),
    precio: String(bloque.precio)
  })

  // Si el paquete cambia desde afuera —otra pestaña, otro administrador— el
  // formulario sigue al dato. Sin esto, la fila mostraría lo que se tipeó recién
  // sobre un valor que ya no es el guardado.
  useEffect(() => {
    setForm({ nombre: bloque.nombre, minutos: String(bloque.minutos), precio: String(bloque.precio) })
  }, [bloque.id, bloque.nombre, bloque.minutos, bloque.precio])

  const guardar = useMutation({
    mutationFn: (cambios: Record<string, unknown>) =>
      apiRequest<Bloque>(`/tiempo/bloques/${bloque.id}`, { method: 'PATCH', body: cambios }),
    onSuccess: onSaved,
    onError: (e) => onError(errorMessage(e, t('admin.packs.saveFailed')))
  })

  const minutos = Number(form.minutos) || 0
  const precio = Number(form.precio) || 0
  const sucio = form.nombre !== bloque.nombre ||
    minutos !== bloque.minutos ||
    precio !== bloque.precio

  return (
    <TableRow sx={{ opacity: bloque.enabled ? 1 : 0.5 }}>
      <TableCell sx={{ minWidth: 140 }}>
        <TextField variant="standard" fullWidth value={form.nombre}
          onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
      </TableCell>
      <TableCell align="right" sx={{ minWidth: 120 }}>
        <TextField variant="standard" value={form.minutos}
          slotProps={{ htmlInput: { inputMode: 'numeric', style: { textAlign: 'right' } } }}
          onChange={(e) => setForm({ ...form, minutos: e.target.value.replace(/\D/g, '') })} />
        <Typography variant="caption" color="text.secondary" display="block">
          {tiempoLegible(minutos * 60)}
        </Typography>
      </TableCell>
      <TableCell align="right" sx={{ minWidth: 100 }}>
        <TextField variant="standard" value={form.precio}
          slotProps={{ htmlInput: { inputMode: 'decimal', style: { textAlign: 'right' } } }}
          onChange={(e) => setForm({ ...form, precio: e.target.value.replace(/[^\d.]/g, '') })} />
      </TableCell>
      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
        {minutos > 0
          ? <Chip size="small" variant="outlined" label={(precio / minutos).toFixed(2)} />
          : '—'}
      </TableCell>
      <TableCell align="center">
        <Switch size="small" checked={bloque.enabled} disabled={guardar.isPending}
          onChange={(e) => guardar.mutate({ enabled: e.target.checked })} />
      </TableCell>
      <TableCell align="right">
        {/* Aparece sólo con cambios sin guardar: un botón siempre presente en
            cada fila es ruido, y peor, no distingue la fila que está editada. */}
        {sucio && (
          <Tooltip title={t('common.actions.save')}>
            <span>
              <IconButton size="small" color="primary" disabled={guardar.isPending || minutos <= 0}
                onClick={() => guardar.mutate({ nombre: form.nombre, minutos, precio })}>
                <SaveIcon fontSize="small" />
              </IconButton>
            </span>
          </Tooltip>
        )}
      </TableCell>
    </TableRow>
  )
}
