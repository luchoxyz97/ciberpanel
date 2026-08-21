import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  Box, Stack, Typography, Chip, Button, ToggleButtonGroup, ToggleButton, Alert,
  IconButton, Tooltip, Card, CardContent, Table, TableBody, TableCell, TableRow,
  CircularProgress, Snackbar, useTheme, useMediaQuery
} from '@mui/material'
import KeyboardIcon from '@mui/icons-material/KeyboardOutlined'
import RefreshIcon from '@mui/icons-material/RefreshOutlined'
import FullscreenIcon from '@mui/icons-material/FullscreenOutlined'
import FullscreenExitIcon from '@mui/icons-material/FullscreenExitOutlined'
import DownloadIcon from '@mui/icons-material/DownloadOutlined'
import ContentCopyIcon from '@mui/icons-material/ContentCopyOutlined'
import VolumeUpIcon from '@mui/icons-material/VolumeUpOutlined'
import VolumeOffIcon from '@mui/icons-material/VolumeOffOutlined'
import FitScreenIcon from '@mui/icons-material/FitScreenOutlined'
import { useQuery } from '@tanstack/react-query'
// Sin esta hoja de estilos xterm renderiza las filas superpuestas y la consola
// de texto queda ilegible.
import '@xterm/xterm/css/xterm.css'
import { vmsApi, type ConnectionInfo } from '../../api/endpoints'
import { OnScreenKeyboard, type KeyboardTarget } from './OnScreenKeyboard'
import { ConsolaRemota } from './spiceClient'
import { crearTargetDeTeclado } from './spiceTarget'
import { instalarGestos, aplicarVista, escalaParaEntrar, type Vista } from './spiceTouch'
import { errorMessage } from '../../shared/errorMessage'
import { qk } from '../../shared/queryKeys'
import { useT } from '../../i18n/t'
import { Trans } from '../../i18n/Trans'

type Mode = 'console' | 'serial' | 'rdp'

const VISTA_INICIAL: Vista = { escala: 1, x: 0, y: 0 }

/**
 * En una pantalla chica el huésped NO se achica al tamaño del teléfono.
 *
 * Un escritorio de Windows a 390 píxeles de ancho no se adapta: los iconos, los
 * menús y los diálogos siguen midiendo lo mismo, así que lo único que se
 * consigue es que no entre nada. Se le pide una resolución cómoda y la pantalla
 * se navega con pellizco y arrastre, que es lo que un teléfono sabe hacer bien.
 */
const RESOLUCION_MOVIL = { ancho: 1280, alto: 720 }

/**
 * Consola de la VM. Se abre en una ventana aparte (`window.open` desde el
 * detalle de la VM) y no dentro del layout del panel: una consola remota
 * necesita toda la pantalla, se la quiere dejar abierta mientras se navega el
 * panel, y el teclado físico tiene que ir a la VM y no a la aplicación.
 *
 * Detalle crítico de implementación, y sigue valiendo: el contenedor donde monta
 * el cliente NO puede tener hijos manejados por React. Antes el mismo <Box>
 * llevaba el lienzo y un <Typography> de "sin conexión" como hijo JSX; al
 * terminar de conectar, el re-render de React reconciliaba ese subárbol y
 * borraba el lienzo recién creado → la consola quedaba en negro. Por eso el
 * cartel de estado va como hermano superpuesto y el div de montaje queda
 * siempre vacío para React.
 */
export function ConsolePage () {
  const t = useT()
  // Los colores del visor viven en `palette.console` y valen lo mismo en los
  // siete temas: es una excepción de VALOR (el marco tiene que quedar oscuro
  // para que lo único brillante sea la pantalla del huésped), no de ubicación.
  const theme = useTheme()
  const esChica = useMediaQuery(theme.breakpoints.down('sm'))
  const { id } = useParams()
  const vmId = Number(id)
  const [params] = useSearchParams()

  const [mode, setMode] = useState<Mode>((params.get('kind') as Mode) || 'console')
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [showKeyboard, setShowKeyboard] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [sonando, setSonando] = useState(false)
  const [hayAgente, setHayAgente] = useState(false)

  // Refs y no estado: cambiarlos no debe disparar un re-render que remonte el
  // contenedor y mate la sesión.
  const viewportRef = useRef<HTMLDivElement>(null)
  const mountRef = useRef<HTMLDivElement>(null)
  const consolaRef = useRef<ConsolaRemota | null>(null)
  const targetRef = useRef<KeyboardTarget | null>(null)
  const cleanupRef = useRef<(() => void) | null>(null)
  const vistaRef = useRef<Vista>({ ...VISTA_INICIAL })

  const mountId = useMemo(() => `consola-${vmId}`, [vmId])

  const vmQuery = useQuery({ queryKey: qk.vm(vmId), queryFn: () => vmsApi.get(vmId) })
  const connQuery = useQuery({ queryKey: [...qk.vm(vmId), 'connection'], queryFn: () => vmsApi.connection(vmId) })

  const vm = vmQuery.data
  const conn: ConnectionInfo | undefined = connQuery.data

  useEffect(() => {
    if (vm) document.title = `${vm.name} — consola`
  }, [vm])

  const setVista = useCallback((v: Vista) => {
    vistaRef.current = v
    if (mountRef.current) aplicarVista(mountRef.current, v)
  }, [])

  /** Encaja el lienzo en el marco. Es lo que hace el doble toque y el botón. */
  const ajustar = useCallback(() => {
    const marco = viewportRef.current
    const lienzo = mountRef.current?.querySelector('canvas')
    if (!marco || !lienzo) return setVista({ ...VISTA_INICIAL })
    const escala = escalaParaEntrar(
      { ancho: marco.clientWidth, alto: marco.clientHeight },
      { ancho: lienzo.width, alto: lienzo.height }
    )
    setVista({
      escala,
      x: Math.max(0, (marco.clientWidth - lienzo.width * escala) / 2),
      y: Math.max(0, (marco.clientHeight - lienzo.height * escala) / 2)
    })
  }, [setVista])

  /** Corta la sesión actual y deja el contenedor limpio para la siguiente. */
  const teardown = useCallback(() => {
    cleanupRef.current?.()
    cleanupRef.current = null
    consolaRef.current?.stop()
    consolaRef.current = null
    targetRef.current = null
    if (mountRef.current) {
      mountRef.current.innerHTML = ''
      mountRef.current.style.height = ''
    }
    vistaRef.current = { ...VISTA_INICIAL }
    setStatus('idle')
    setSonando(false)
    setHayAgente(false)
  }, [])

  const connect = useCallback(async () => {
    if (mode === 'rdp') return
    teardown()
    setError(null)
    setStatus('connecting')

    try {
      const { ws_url: wsUrl } = await vmsApi.consoleTicket(vmId, mode)
      const container = mountRef.current
      const viewport = viewportRef.current
      if (!container || !viewport) return

      if (mode === 'console') {
        const consola = new ConsolaRemota({
          uri: wsUrl,
          mountId,
          onConnected: () => { setStatus('connected'); ajustar() },
          onDisconnected: (limpio) => { setStatus('idle'); if (!limpio) setError(t('console.dropped')) },
          onError: () => { setStatus('error'); setError(t('console.rejected')) },
          onAgent: () => { setHayAgente(true); pedirResolucion() }
        })
        consola.connect()
        consolaRef.current = consola
        targetRef.current = crearTargetDeTeclado({
          get inputs () { return (consola as unknown as { listo: boolean }).listo ? { state: 'ready' } : undefined },
          sendKeyScancode: (sc, down) => consola.sendKeyScancode(sc, down),
          sendCtrlAltDel: () => consola.sendCtrlAltDel()
        })

        // Los gestos van sobre el MARCO y no sobre el lienzo: el lienzo se mueve
        // y se escala, y un oyente sobre algo que se transforma recibe
        // coordenadas que hay que deshacer dos veces.
        const desinstalar = instalarGestos({
          viewport,
          lienzo: container,
          getVista: () => vistaRef.current,
          setVista,
          emitir: (tipo, x, y, boton) => {
            const canvas = container.querySelector('canvas')
            if (!canvas) return
            const ev = new MouseEvent(tipo, { bubbles: true, cancelable: true, button: boton, buttons: tipo === 'mousedown' ? (boton === 2 ? 2 : 1) : 0 })
            // `offsetX`/`offsetY` se definen a mano: son de solo lectura y es lo
            // que el cliente lee para saber dónde está el puntero. Dejar que el
            // navegador los derive de `clientX` obligaría a confiar en cómo cada
            // uno invierte la transformación CSS del lienzo.
            Object.defineProperty(ev, 'offsetX', { get: () => x })
            Object.defineProperty(ev, 'offsetY', { get: () => y })
            canvas.dispatchEvent(ev)
          }
        })

        const onResize = () => pedirResolucion()
        window.addEventListener('resize', onResize)

        cleanupRef.current = () => {
          window.removeEventListener('resize', onResize)
          desinstalar()
        }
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
          // y parece que no conectó.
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, vmId, mountId, teardown, ajustar, setVista])

  /**
   * Le pide al huésped la resolución que corresponde.
   *
   * En pantallas anchas es el tamaño del marco, así que el escritorio ocupa
   * exactamente la ventana y no hay escalado ni bordes negros. En un teléfono se
   * le pide una resolución cómoda y la pantalla se navega con los dedos —ver
   * `RESOLUCION_MOVIL`—, porque encoger un escritorio a 390 px no lo adapta, lo
   * vuelve ilegible.
   */
  const pedirResolucion = useCallback(() => {
    const consola = consolaRef.current
    const marco = viewportRef.current
    if (!consola || !marco) return
    if (esChica) {
      consola.resize(RESOLUCION_MOVIL.ancho, RESOLUCION_MOVIL.alto)
      window.setTimeout(ajustar, 400)
    } else {
      consola.resize(marco.clientWidth, marco.clientHeight)
      window.setTimeout(() => setVista({ ...VISTA_INICIAL }), 400)
    }
  }, [esChica, ajustar, setVista])

  // Conecta al entrar y cada vez que se cambia de pestaña. El cleanup del
  // efecto es lo que garantiza que no queden dos sesiones vivas a la vez.
  useEffect(() => {
    if (mode !== 'rdp') connect()
    return () => { cleanupRef.current?.(); cleanupRef.current = null; consolaRef.current?.stop() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, vmId])

  const rdpMethod = conn?.methods.find((m) => m.type === 'rdp')
  const serialMethod = conn?.methods.find((m) => m.type === 'serial')
  // Que el método EXISTA para este sistema operativo, que es lo que decide si
  // la pestaña se ve.
  const availableModes: Mode[] = ['console', ...(serialMethod ? ['serial' as Mode] : []), ...(rdpMethod ? ['rdp' as Mode] : [])]

  // Y aparte: si HAY POR DÓNDE. Un RDP contra una VM sin IP pública no tiene
  // destino —el backend ya contesta `available: false`, `host: null` y una nota
  // que lo explica— y esta pantalla lo ignoraba: mostraba la dirección como
  // `:3389` y un botón de descarga que disparaba un 400 que nadie veía.
  //
  // Se grisa en vez de esconderse, que es el criterio del resto del panel.
  const rdpAlcanzable = Boolean(rdpMethod?.available)

  // Si el SO detectado no ofrece el modo activo (ej. RDP en una VM Linux), se
  // vuelve a la consola en vez de mostrar una pestaña rota.
  useEffect(() => {
    if (conn && !availableModes.includes(mode)) setMode('console')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn])

  // El estado de pantalla completa sale del EVENTO del navegador y nunca del
  // clic. Se entra y se sale también por fuera del botón —ESC y F11 son del
  // navegador y no se pueden interceptar—, así que si el icono se actualizara en
  // el handler quedaría mintiendo apenas el usuario use el teclado.
  useEffect(() => {
    const sync = () => setIsFullscreen(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', sync)
    sync()
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  const toggleFullscreen = useCallback(() => {
    // Las dos devuelven una Promise: sin `.catch` un rechazo del navegador
    // (gesto no válido, permiso denegado) queda como unhandled rejection.
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {})
    else document.documentElement.requestFullscreen().catch(() => {})
  }, [])

  /**
   * El botón de sonido ES el gesto que la política de autoplay exige. Por eso
   * arranca en silencio: no es una preferencia, es la única forma de que el
   * navegador deje sonar algo.
   */
  const alternarSonido = useCallback(async () => {
    const consola = consolaRef.current
    if (!consola) return
    if (!consola.hayAudio) { setError(t('console.soundUnsupported')); return }
    setSonando(await consola.setSonido(!sonando))
  }, [sonando, t])

  const statusChip = {
    idle: { label: t('console.disconnected'), color: 'default' as const },
    connecting: { label: t('console.connecting'), color: 'info' as const },
    connected: { label: t('console.connected'), color: 'success' as const },
    error: { label: t('console.error'), color: 'error' as const }
  }[status]

  function copy (value: string) {
    navigator.clipboard.writeText(value).then(() => setCopied(true)).catch(() => {})
  }

  const enConsola = mode === 'console'

  return (
    <Box sx={{ height: '100dvh', display: 'flex', flexDirection: 'column', bgcolor: 'console.surface' }}>
      {/* Barra superior. `flexWrap` con `useFlexGap` es lo que hace que en un
          teléfono los controles bajen a una segunda fila en vez de comprimirse
          hasta ser intocables. */}
      <Stack
        direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap
        sx={{ px: { xs: 1, sm: 2 }, py: 1, bgcolor: 'background.paper', borderBottom: 1, borderColor: 'divider' }}
      >
        <Typography variant="subtitle1" fontWeight={600} noWrap sx={{ maxWidth: { xs: 140, sm: 'none' } }}>
          {vm?.name || `VM ${vmId}`}
        </Typography>
        {conn?.os_name && <Chip size="small" variant="outlined" label={conn.os_name} sx={{ display: { xs: 'none', md: 'inline-flex' } }} />}
        <Chip size="small" color={statusChip.color} label={statusChip.label} variant="outlined" />

        <Box sx={{ flexGrow: 1 }} />

        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_e, v) => v && setMode(v)}>
          <ToggleButton value="console">{t('console.local')}</ToggleButton>
          {/* La etiqueta la manda el backend: el modo `serial` del panel es la
              consola SERIE de libvirt, y cuando la VM no tiene una vía de entrada
              externa se llama «Terminal del panel». Decirle SSH ahí hace creer
              que el SSH está roto, cuando lo que no hay es por dónde. */}
          {serialMethod && <ToggleButton value="serial">{serialMethod.label}</ToggleButton>}
          {rdpMethod && (
            <ToggleButton value="rdp" disabled={!rdpAlcanzable}>{rdpMethod.label}</ToggleButton>
          )}
        </ToggleButtonGroup>

        {enConsola && (
          <>
            <Tooltip title={sonando ? t('console.soundOff') : t('console.soundOn')}>
              <span>
                <IconButton
                  size="small"
                  color={sonando ? 'primary' : 'default'}
                  disabled={status !== 'connected'}
                  onClick={alternarSonido}
                  aria-label={sonando ? t('console.soundOff') : t('console.soundOn')}
                >
                  {sonando ? <VolumeUpIcon /> : <VolumeOffIcon />}
                </IconButton>
              </span>
            </Tooltip>
            <Tooltip title={t('console.fitScreen')}>
              <span>
                <IconButton size="small" disabled={status !== 'connected'} onClick={ajustar} aria-label={t('console.fitScreen')}>
                  <FitScreenIcon />
                </IconButton>
              </span>
            </Tooltip>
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
          </>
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
      {enConsola && status === 'connected' && !hayAgente && (
        <Alert severity="info" sx={{ borderRadius: 0, py: 0 }}>{t('console.agentMissing')}</Alert>
      )}

      {/* Cuerpo */}
      <Box ref={viewportRef} sx={{ flexGrow: 1, position: 'relative', minHeight: 0, overflow: 'hidden' }}>
        {mode === 'rdp' ? (
          <Box sx={{ p: { xs: 2, sm: 3 }, overflow: 'auto', height: '100%' }}>
            <Card variant="outlined" sx={{ maxWidth: 640 }}>
              <CardContent>
                <Typography variant="h6" gutterBottom>{t('console.rdp')}</Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
                  <Trans k="console.rdpHelp" c={{ c: <code /> }} />
                </Typography>
                {/* Sin destino no hay tarjeta de datos: la nota del backend dice
                    por qué y a dónde ir. Va como TEXTO y no como tooltip de la
                    pestaña gris —en un teléfono no hay hover, y un tooltip es una
                    explicación que nadie lee. */}
                {!rdpAlcanzable && (
                  <Alert severity="info">{rdpMethod?.note || t('console.rdpUnreachable')}</Alert>
                )}
                {rdpAlcanzable && <Box sx={{ overflowX: 'auto' }}><Table size="small">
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
                </Table></Box>}
                <Button
                  sx={{ mt: 2 }} variant="contained" startIcon={<DownloadIcon />}
                  disabled={!rdpAlcanzable}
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
                encabezado). El cliente y xterm escriben acá directamente.
                `touchAction: none` es lo que evita que el navegador se quede con
                el gesto para hacer scroll de la página antes de que llegue acá. */}
            <Box
              ref={mountRef}
              id={mountId}
              sx={{
                position: 'absolute', top: 0, left: 0,
                width: enConsola ? 'max-content' : '100%',
                height: enConsola ? 'auto' : '100%',
                touchAction: 'none',
                bgcolor: enConsola ? theme.palette.console.canvas : theme.palette.console.terminal,
                '& canvas': { display: 'block', outline: 'none' },
                // El <audio> que crea el cliente no tiene por qué verse.
                '& audio': { display: 'none' }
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

      {mode === 'serial' && serialMethod?.host && (
        <Box sx={{ px: 2, py: 0.75, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider', overflowX: 'auto' }}>
          <Typography variant="caption" color="text.secondary" noWrap>
            {t('console.serialHelp')} <code>ssh {serialMethod.username}@{serialMethod.host} -p {serialMethod.port}</code>
            <IconButton size="small" onClick={() => copy(`ssh ${serialMethod.username}@${serialMethod.host} -p ${serialMethod.port}`)}>
              <ContentCopyIcon sx={{ fontSize: 13 }} />
            </IconButton>
          </Typography>
        </Box>
      )}

      {/* La ayuda de gestos solo donde hay dedos, y solo mientras el teclado no
          esté ocupando la parte de abajo. */}
      {enConsola && esChica && status === 'connected' && !showKeyboard && (
        <Box sx={{ px: 1.5, py: 0.5, bgcolor: 'background.paper', borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" color="text.secondary">{t('console.touchHint')}</Typography>
        </Box>
      )}

      {enConsola && showKeyboard && (
        <OnScreenKeyboard target={targetRef.current} disabled={status !== 'connected'} />
      )}

      <Snackbar open={copied} autoHideDuration={1800} onClose={() => setCopied(false)} message={t('common.actions.copied')} />
    </Box>
  )
}
