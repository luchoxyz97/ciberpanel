import { useCallback, useEffect, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Box, Stack, Typography, Chip, Button, ToggleButtonGroup, ToggleButton, Alert,
  IconButton, Tooltip, Card, CardContent, Table, TableBody, TableCell, TableRow,
  CircularProgress, Snackbar
, useTheme } from '@mui/material'
import KeyboardIcon from '@mui/icons-material/KeyboardOutlined'
import RefreshIcon from '@mui/icons-material/RefreshOutlined'
import FullscreenIcon from '@mui/icons-material/FullscreenOutlined'
import FullscreenExitIcon from '@mui/icons-material/FullscreenExitOutlined'
import DownloadIcon from '@mui/icons-material/DownloadOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import { useQuery } from '@tanstack/react-query'
// Sin esta hoja de estilos xterm renderiza las filas superpuestas y la consola
// de texto queda ilegible.
import '@xterm/xterm/css/xterm.css'
import { vmsApi, type ConnectionInfo } from '../../api/endpoints'
import { OnScreenKeyboard, type KeyboardTarget } from './OnScreenKeyboard'
import { errorMessage } from '../../shared/errorMessage'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

type Mode = 'vnc' | 'ssh' | 'rdp'

/**
 * Consola de la VM. Se abre en una ventana aparte (`window.open` desde el
 * detalle de la VM) y no dentro del layout del panel: una consola remota
 * necesita toda la pantalla, se la quiere dejar abierta mientras se navega el
 * panel, y el teclado fisico tiene que ir a la VM y no a la aplicacion.
 *
 * Detalle critico de implementacion: el contenedor donde monta noVNC/xterm NO
 * puede tener hijos manejados por React. Antes el mismo <Box> llevaba el canvas
 * de noVNC y un <Typography> de "sin conexion" como hijo JSX; al terminar de
 * conectar, el re-render de React reconciliaba ese subarbol y borraba el canvas
 * recien creado -> la consola quedaba en negro. Por eso el cartel de estado va
 * como hermano superpuesto y el div de montaje queda siempre vacio para React.
 */
export function ConsolePage () {
  const t = useT()
  // Los colores del visor viven en `palette.console` y valen lo mismo en los
  // siete temas: es una excepción de VALOR (el marco tiene que quedar oscuro
  // para que lo único brillante sea la pantalla del huésped), no de ubicación.
  // noVNC y xterm reciben strings crudos y no saben nada de MUI.
  const theme = useTheme()
  const { id } = useParams()
  const vmId = Number(id)
  const [params] = useSearchParams()

  const [mode, setMode] = useState<Mode>((params.get('kind') as Mode) || 'vnc')
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [showKeyboard, setShowKeyboard] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)

  // Refs y no estado: cambiarlos no debe disparar un re-render que remonte el
  // contenedor y mate la sesion.
  const mountRef = useRef<HTMLDivElement>(null)
  const rfbRef = useRef<KeyboardTarget & { disconnect(): void, scaleViewport: boolean } | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)

  const vmQuery = useQuery({ queryKey: qk.vm(vmId), queryFn: () => vmsApi.get(vmId) })
  const connQuery = useQuery({ queryKey: [...qk.vm(vmId), 'connection'], queryFn: () => vmsApi.connection(vmId) })

  const vm = vmQuery.data
  const conn: ConnectionInfo | undefined = connQuery.data

  useEffect(() => {
    if (vm) document.title = `${vm.name} — consola`
  }, [vm])

  /** Corta la sesion actual y deja el contenedor limpio para la siguiente. */
  const teardown = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = null
    rfbRef.current = null
    if (mountRef.current) mountRef.current.innerHTML = ''
    setStatus('idle')
  }, [])

  const connect = useCallback(async () => {
    if (mode === 'rdp') return
    teardown()
    setError(null)
    setStatus('connecting')

    try {
      const { ws_url: wsUrl } = await vmsApi.consoleTicket(vmId, mode)
      const container = mountRef.current
      if (!container) return

      if (mode === 'vnc') {
        const { default: RFB } = await import('@novnc/novnc')
        const rfb = new RFB(container, wsUrl)
        rfb.scaleViewport = true
        rfb.focusOnClick = true
        rfb.background = theme.palette.console.canvas

        rfb.addEventListener('connect', () => { setStatus('connected'); rfb.focus() })
        rfb.addEventListener('disconnect', (ev) => {
          const detail = (ev as CustomEvent).detail
          setStatus('idle')
          if (detail && detail.clean === false) setError(t('console.vncDropped'))
        })
        rfb.addEventListener('securityfailure', () => {
          setStatus('error')
          setError(t('console.vncRejected'))
        })

        rfbRef.current = rfb
        cleanupRef.current = () => { try { rfb.disconnect() } catch { /* ya cerrada */ } }
      } else {
        const [{ Terminal }, { FitAddon }] = await Promise.all([
          import('@xterm/xterm'),
          import('@xterm/addon-fit')
        ])
        const term = new Terminal({
          convertEol: true,
          cursorBlink: true,
          fontSize: 14,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          theme: { background: theme.palette.console.terminal }
        })
        const fit = new FitAddon()
        term.loadAddon(fit)
        term.open(container)
        fit.fit()

        const socket = new WebSocket(wsUrl)
        socket.onopen = () => {
          setStatus('connected')
          term.focus()
          // Un Enter inicial fuerza al getty a redibujar el prompt: si no, la
          // consola serie queda en blanco hasta que el usuario toque una tecla
          // y parece que no conecto.
          socket.send('\r')
        }
        socket.onmessage = (ev) => term.write(typeof ev.data === 'string' ? ev.data : '')
        socket.onerror = () => { setStatus('error'); setError(t('console.textFailed')) }
        socket.onclose = () => setStatus('idle')
        term.onData((data) => { if (socket.readyState === WebSocket.OPEN) socket.send(data) })

        const onResize = () => { try { fit.fit() } catch { /* contenedor oculto */ } }
        window.addEventListener('resize', onResize)

        cleanupRef.current = () => {
          window.removeEventListener('resize', onResize)
          try { socket.close() } catch { /* ya cerrado */ }
          term.dispose()
        }
      }
    } catch (e) {
      setStatus('error')
      setError(errorMessage(e, t('console.openFailed')))
    }
  }, [mode, vmId, teardown])

  // Conecta al entrar y cada vez que se cambia de pestana. El cleanup del
  // efecto es lo que garantiza que no queden dos sesiones vivas a la vez.
  useEffect(() => {
    if (mode !== 'rdp') connect()
    return () => { cleanupRef.current?.(); cleanupRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, vmId])

  const rdpMethod = conn?.methods.find((m) => m.type === 'rdp')
  const sshMethod = conn?.methods.find((m) => m.type === 'ssh')
  // Que el metodo EXISTA para este sistema operativo, que es lo que decide si
  // la pestaña se ve.
  const availableModes: Mode[] = ['vnc', ...(sshMethod ? ['ssh' as Mode] : []), ...(rdpMethod ? ['rdp' as Mode] : [])]

  // Y aparte: si HAY POR DONDE. Un RDP contra una VM sin IP publica no tiene
  // destino -- el backend ya contesta `available: false`, `host: null` y una
  // nota que lo explica-- y esta pantalla lo ignoraba: mostraba la direccion
  // como `:3389` y un boton de descarga que disparaba un 400 que nadie veia.
  //
  // Se grisa en vez de esconderse, que es el criterio del resto del panel (el
  // plan vedado a una cuenta de prueba tampoco se esconde, se grisa con el
  // motivo): quien busca RDP porque sabe que existe merece leer por que no esta,
  // no encontrar la pestaña desaparecida.
  const rdpAlcanzable = Boolean(rdpMethod?.available)

  // Si el SO detectado no ofrece el modo activo (ej. RDP en una VM Linux), se
  // vuelve a VNC en vez de mostrar una pestana rota.
  useEffect(() => {
    if (conn && !availableModes.includes(mode)) setMode('vnc')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn])

  // El estado de pantalla completa sale del EVENTO del navegador y nunca del
  // clic. Se entra y se sale tambien por fuera del boton -ESC y F11 son del
  // navegador y no se pueden interceptar-, asi que si el icono se actualizara
  // en el handler quedaria mintiendo apenas el usuario use el teclado.
  // `fullscreenchange` es la unica fuente de verdad.
  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', sync)
    sync()
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const toggleFullscreen = useCallback(() => {
    // Las dos devuelven una Promise: sin `.catch` un rechazo del navegador
    // (gesto no valido, permiso denegado) queda como unhandled rejection.
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else document.documentElement.requestFullscreen().catch(() => {})
  }, [])

  const statusChip = {
    idle: { label: t('console.disconnected'), color: 'default' as const },
    connecting: { label: t('console.connecting'), color: 'info' as const },
    connected: { label: t('console.connected'), color: 'success' as const },
    error: { label: t('console.error'), color: 'error' as const }
  }[status]

  function copy (value: string) {
    navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => {})
  }

  return (
    <Box sx={{ height: '100vh', display: 'flex', flexDirection: 'column', bgcolor: 'console.surface' }}>
      {/* Barra superior */}
      <Stack
        direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap
        sx={{ px: 2, py: 1, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider' }}
      >
        <Typography variant="subtitle1" fontWeight={600} noWrap>
          {vm?.name || `VM ${vmId}`}
        </Typography>
        {conn?.os_name && <Chip size="small" variant="outlined" label={conn.os_name} />}
        <Chip size="small" color={statusChip.color} label={statusChip.label} variant="outlined" />

        <Box sx={{ flexGrow: 1 }} />

        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_e, v) => v && setMode(v)}>
          <ToggleButton value="vnc">VNC</ToggleButton>
          {/* La etiqueta la manda el backend: el `kind: 'ssh'` del panel es la
              consola SERIE de libvirt, y cuando la VM no tiene una via de
              entrada externa se llama «Terminal del panel». Decirle SSH ahi hace
              creer que el SSH esta roto, cuando lo que no hay es por donde. */}
          {sshMethod && <ToggleButton value="ssh">{sshMethod.label}</ToggleButton>}
          {rdpMethod && (
            <ToggleButton value="rdp" disabled={!rdpAlcanzable}>{rdpMethod.label}</ToggleButton>
          )}
        </ToggleButtonGroup>

        {mode === 'vnc' && (
          <Tooltip title={t('console.keyboardTooltip')}>
            <IconButton
              size="small"
              color={showKeyboard ? 'primary' : 'default'}
              onClick={() => setShowKeyboard((v) => !v)}
              aria-label={t('console.onScreenKeyboard')}
            >
              <KeyboardIcon />
            </IconButton>
          </Tooltip>
        )}
        {mode !== 'rdp' && (
          <Tooltip title={t('console.reconnect')}>
            <IconButton size="small" onClick={connect} aria-label={t('console.reconnect')}><RefreshIcon /></IconButton>
          </Tooltip>
        )}
        <Tooltip title={isFullscreen ? t('console.exitFullscreen') : t('console.fullscreen')}>
          <IconButton
            size="small"
            color={isFullscreen ? 'primary' : 'default'}
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? t('console.exitFullscreen') : t('console.fullscreen')}
          >
            {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
          </IconButton>
        </Tooltip>
      </Stack>

      {error && <Alert severity="warning" onClose={() => setError(null)} sx={{ borderRadius: 0 }}>{error}</Alert>}

      {/* Cuerpo */}
      <Box sx={{ flexGrow: 1, position: 'relative', minHeight: 0, overflow: 'hidden' }}>
        {mode === 'rdp' ? (
          <Box sx={{ p: 3, overflow: 'auto', height: '100%' }}>
            <Card variant="outlined" sx={{ maxWidth: 640 }}>
              <CardContent>
                <Typography variant="h6" gutterBottom>{t('console.rdp')}</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  <Trans k="console.rdpHelp" c={{ c: <code /> }} />
                </Typography>
                {/* Sin destino no hay tarjeta de datos: la nota del backend dice
                    por que y a donde ir. Va como TEXTO y no como tooltip de la
                    pestaña gris -- en un telefono no hay hover, y un tooltip es
                    una explicacion que nadie lee. */}
                {!rdpAlcanzable && (
                  <Alert severity="info">{rdpMethod?.note || t('console.rdpUnreachable')}</Alert>
                )}
                {rdpAlcanzable && <Table size="small">
                  <TableBody>
                    <TableRow>
                      <TableCell>{t('console.address')}</TableCell>
                      <TableCell>
                        <code>{rdpMethod?.host}:{rdpMethod?.port}</code>
                        <IconButton size="small" onClick={() => copy(`${rdpMethod?.host}:${rdpMethod?.port}`)}>
                          <ContentCopyIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>{t('console.user')}</TableCell>
                      <TableCell>
                        <code>{rdpMethod?.username}</code>
                        <IconButton size="small" onClick={() => copy(rdpMethod?.username || '')}>
                          <ContentCopyIcon sx={{ fontSize: 14 }} />
                        </IconButton>
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell>{t('console.password')}</TableCell>
                      <TableCell>{t('console.passwordHint')}</TableCell>
                    </TableRow>
                  </TableBody>
                </Table>}
                <Button
                  sx={{ mt: 2 }} variant="contained" startIcon={<DownloadIcon />}
                  disabled={!rdpAlcanzable}
                  // Con `.catch`, como en la pantalla de detalle: sin el, el 400
                  // del backend quedaba en una promesa rechazada suelta y el
                  // boton parecia no hacer nada.
                  onClick={() => vmsApi.downloadRdp(vmId, vm?.name || `vm-${vmId}`).catch((e) => setError(errorMessage(e, t('console.rdpDownloadFailed'))))}
                >
                  {t('common.actions.download', { what: '.rdp' })}
                </Button>
              </CardContent>
            </Card>
          </Box>
        ) : (
          <>
            {/* Contenedor de montaje: SIEMPRE sin hijos JSX (ver comentario del
                encabezado). noVNC y xterm escriben acá directamente. */}
            <Box
              ref={mountRef}
              sx={{
                position: 'absolute', inset: 0,
                bgcolor: mode === 'vnc' ? theme.palette.console.canvas : theme.palette.console.terminal,
                '& canvas': { display: 'block' }
              }}
            />
            {status !== 'connected' && (
              <Box sx={{
                position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 2, pointerEvents: 'none', color: 'console.muted'
              }}>
                {status === 'connecting' && <CircularProgress size={28} />}
                <Typography variant="body2">
                  {status === 'connecting' ? t('console.connecting') : t('console.noConnection')}
                </Typography>
                {status !== 'connecting' && (
                  <Button variant="contained" size="small" sx={{ pointerEvents: 'auto' }} onClick={connect}>
                    {t('console.connect')}
                  </Button>
                )}
              </Box>
            )}
          </>
        )}
      </Box>

      {mode === 'ssh' && sshMethod?.host && (
        <Box sx={{ px: 2, py: 0.75, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="text.secondary">
            {t('console.serialHelp')} <code>ssh {sshMethod.username}@{sshMethod.host} -p {sshMethod.port}</code>
            <IconButton size="small" onClick={() => copy(`ssh ${sshMethod.username}@${sshMethod.host} -p ${sshMethod.port}`)}>
              <ContentCopyIcon sx={{ fontSize: 13 }} />
            </IconButton>
          </Typography>
        </Box>
      )}

      {mode === 'vnc' && showKeyboard && (
        <OnScreenKeyboard target={rfbRef.current} disabled={status !== 'connected'} />
      )}

      <Snackbar open={copied} autoHideDuration={1800} onClose={() => setCopied(false)} message={t('common.actions.copied')} />
    </Box>
  )
}
