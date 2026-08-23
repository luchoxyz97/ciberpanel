import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert, Box, Button, Card, CardContent, Chip, Divider, IconButton, InputAdornment, Stack, Switch,
  Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography
} from '@mui/material'
import AddIcon from '@mui/icons-material/Add'
import SaveIcon from '@mui/icons-material/SaveOutlined'
import DeleteIcon from '@mui/icons-material/DeleteOutline'
import { apiRequest } from '../../../api/client'
import { ApiError } from '../../../api/ApiError'
import { errorMessage } from '../../../shared/errorMessage'
import { paquetesQueNadieCompraria } from './escaleraDePrecios'
import { tiempoLegible } from '../../../shared/Reloj'
import { ConfirmDialog } from '../../../components/ConfirmDialog'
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
 * EL BOTÓN DE BORRAR LO DECIDE EL HISTORIAL, NO UNA POLÍTICA
 * ------------------------------------------------------------------------
 *
 * `payments.bloque_id` apunta a estas filas, así que borrar un paquete ya
 * vendido dejaría pagos históricos sin poder decir qué se vendió. Pero uno que
 * nunca se vendió no le debe nada al historial, y obligarlo a quedarse apagado
 * para siempre sólo acumula filas muertas en una tabla que se mira desde el
 * teléfono.
 *
 * Entonces el botón está siempre y el backend decide: sin ventas borra de
 * verdad; con ventas devuelve 409 y el conteo, y este diálogo cambia solo —
 * explica cuántas veces se vendió y el botón pasa a «Ocultarlo», que es el
 * interruptor de siempre. Un paquete apagado desaparece del catálogo del
 * cliente, que es todo lo que se quiere al «borrarlo».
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
/** Cómo se dibuja la plata, tal como lo dejó configurado «Cómo se cobra». */
export interface Moneda { etiqueta: string, posicion: 'prefix' | 'suffix' }

export function PaquetesDeTiempo ({ onError }: { onError: (m: string) => void }) {
  const t = useT()
  const qc = useQueryClient()
  const [nuevo, setNuevo] = useState({ ...NUEVO })
  const [abierto, setAbierto] = useState(false)
  const [aBorrar, setABorrar] = useState<Bloque | null>(null)
  // Cuántas veces se vendió el paquete que se quiso borrar. `null` mientras no
  // se sabe; con un número, el diálogo deja de ofrecer borrar y ofrece apagar.
  const [vendido, setVendido] = useState<number | null>(null)

  const query = useQuery({
    queryKey: ['bloques', 'todos'],
    queryFn: () => apiRequest<Bloque[]>('/tiempo/bloques/todos')
  })

  // Sólo entre los ENCENDIDOS: un paquete apagado no está a la venta, así que
  // ni compite con los otros ni puede quedar invendible.
  const invendibles = useMemo(
    () => paquetesQueNadieCompraria((query.data ?? []).filter((b) => b.enabled)),
    [query.data]
  )

  /*
    La etiqueta de la moneda sale de la MISMA consulta que usa «Cómo se cobra»,
    con la misma clave: es una sola petición para las dos tarjetas, y cambiar
    ahí el símbolo se ve acá sin recargar. No es decorativo — un precio sin
    moneda al lado no se distingue de una cantidad de minutos.
  */
  const ajustes = useQuery({
    queryKey: ['pagos', 'ajustes'],
    queryFn: () => apiRequest<{ currency: string, currency_position: 'prefix' | 'suffix' }>('/payments/settings')
  })
  const moneda: Moneda = {
    etiqueta: ajustes.data?.currency || '$',
    posicion: ajustes.data?.currency_position || 'prefix'
  }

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

  const borrar = useMutation({
    mutationFn: (b: Bloque) => apiRequest<{ id: number }>(`/tiempo/bloques/${b.id}`, { method: 'DELETE' }),
    onSuccess: () => { cerrarBorrado(); refrescar() },
    onError: (e) => {
      // El 409 no es un fallo que haya que gritar: es la respuesta esperada para
      // un paquete que ya se vendió. En vez del cartel rojo de arriba, el mismo
      // diálogo se convierte en la oferta de apagarlo.
      if (e instanceof ApiError && e.status === 409) {
        const d = e.details as { vendido?: number } | undefined
        setVendido(typeof d?.vendido === 'number' ? d.vendido : 0)
        return
      }
      cerrarBorrado()
      onError(errorMessage(e, t('admin.packs.deleteFailed')))
    }
  })

  const ocultar = useMutation({
    mutationFn: (b: Bloque) =>
      apiRequest<Bloque>(`/tiempo/bloques/${b.id}`, { method: 'PATCH', body: { enabled: false } }),
    onSuccess: () => { cerrarBorrado(); refrescar() },
    onError: (e) => { cerrarBorrado(); onError(errorMessage(e, t('admin.packs.saveFailed'))) }
  })

  function cerrarBorrado () { setABorrar(null); setVendido(null) }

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

        {/* No bloquea guardar: puede haber una razón para dejar un paquete
            invendible un rato. Sólo dice cuál es y con qué se le gana, que es
            lo que no se ve mirando la columna de precios. */}
        {invendibles.length > 0 && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            {invendibles.map((x) => (
              <div key={x.nombre}>
                {t('admin.packs.unsellable', {
                  pack: x.nombre,
                  como: x.como,
                  precio: x.precio.toLocaleString('es-AR')
                })}
              </div>
            ))}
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
                <TableCell align="right">{t('admin.packs.perHour')}</TableCell>
                <TableCell align="center">{t('admin.packs.active')}</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {(query.data || []).map((b) => (
                <FilaDeBloque key={b.id} bloque={b} moneda={moneda} onError={onError}
                  onSaved={refrescar} onBorrar={() => { setVendido(null); setABorrar(b) }} />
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

      {/* Un solo diálogo con dos caras. La segunda no se pide: la trae el 409
          del backend, que es el único que sabe si este paquete se vendió. */}
      <ConfirmDialog
        open={Boolean(aBorrar)}
        title={vendido === null ? t('admin.packs.deleteTitle') : t('admin.packs.hideTitle')}
        destructive={vendido === null}
        confirmLabel={vendido === null ? t('common.actions.delete') : t('admin.packs.hideAction')}
        loading={borrar.isPending || ocultar.isPending}
        message={vendido === null
          ? <>{t('admin.packs.deleteBody')} <b>{aBorrar?.nombre}</b>{t('admin.packs.deleteTail')}</>
          : t('admin.packs.soldBody', { nombre: aBorrar?.nombre || '', veces: vendido })}
        onConfirm={() => (vendido === null ? borrar.mutate(aBorrar!) : ocultar.mutate(aBorrar!))}
        onClose={cerrarBorrado}
      />
    </Card>
  )
}

function FilaDeBloque ({ bloque, moneda, onError, onSaved, onBorrar }: {
  bloque: Bloque
  moneda: Moneda
  onError: (m: string) => void
  onSaved: () => void
  onBorrar: () => void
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

  /*
    Con borde y no `variant="standard"`. El subrayado tenue era honesto sobre la
    jerarquía visual y mentía sobre lo único que importa acá: que estos números
    SE EDITAN. Más de una vez se buscó dónde cambiar el precio de una hora
    mirando justo el campo donde se cambia.
  */
  const adorno = moneda.posicion === 'prefix'
    ? { startAdornment: <InputAdornment position="start">{moneda.etiqueta}</InputAdornment> }
    : { endAdornment: <InputAdornment position="end">{moneda.etiqueta}</InputAdornment> }

  return (
    <TableRow sx={{ opacity: bloque.enabled ? 1 : 0.5 }}>
      <TableCell sx={{ minWidth: 160 }}>
        <TextField size="small" fullWidth value={form.nombre}
          onChange={(e) => setForm({ ...form, nombre: e.target.value })} />
      </TableCell>
      <TableCell align="right" sx={{ minWidth: 130 }}>
        <TextField size="small" value={form.minutos}
          slotProps={{ htmlInput: { inputMode: 'numeric', style: { textAlign: 'right' } } }}
          onChange={(e) => setForm({ ...form, minutos: e.target.value.replace(/\D/g, '') })} />
        <Typography variant="caption" color="text.secondary" display="block">
          {tiempoLegible(minutos * 60)}
        </Typography>
      </TableCell>
      <TableCell align="right" sx={{ minWidth: 140 }}>
        <TextField size="small" value={form.precio}
          slotProps={{
            input: adorno,
            htmlInput: { inputMode: 'decimal', style: { textAlign: 'right' } }
          }}
          onChange={(e) => setForm({ ...form, precio: e.target.value.replace(/[^\d.]/g, '') })} />
      </TableCell>
      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
        {minutos > 0
          ? <Chip size="small" variant="outlined"
              label={Math.round(precio / (minutos / 60)).toLocaleString('es-AR')} />
          : '—'}
      </TableCell>
      <TableCell align="center">
        <Switch size="small" checked={bloque.enabled} disabled={guardar.isPending}
          onChange={(e) => guardar.mutate({ enabled: e.target.checked })} />
      </TableCell>
      <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
        {/*
          El botón está SIEMPRE, apagado mientras no haya nada que guardar. Antes
          aparecía sólo con la fila sucia, y el efecto era el contrario al
          buscado: quien no sabía que existía tampoco descubría que la tabla se
          editaba, porque el botón no estaba ahí para insinuarlo.
        */}
        <Tooltip title={t('common.actions.save')}>
          <span>
            <IconButton size="small" color="primary" disabled={!sucio || guardar.isPending || minutos <= 0}
              onClick={() => guardar.mutate({ nombre: form.nombre, minutos, precio })}>
              <SaveIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
        <Tooltip title={t('common.actions.delete')}>
          <span>
            <IconButton size="small" disabled={guardar.isPending} onClick={onBorrar}>
              <DeleteIcon fontSize="small" />
            </IconButton>
          </span>
        </Tooltip>
      </TableCell>
    </TableRow>
  )
}
