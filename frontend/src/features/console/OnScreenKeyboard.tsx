import { useCallback, useEffect, useRef, useState } from 'react'
import { Box, Stack, Tooltip, Typography, TextField, IconButton, Button } from '@mui/material'
import SendIcon from '@mui/icons-material/Send'
import {
  KEYSYM, MAIN_ROWS, NAV_GRID, NUMPAD_CELLS, needsShift,
  type KeyDef, type ModifierId
} from './keyboardLayout'
import { useT } from '../../i18n/t'

/**
 * Teclado en pantalla para la consola grafica, con la distribucion fisica de un
 * ANSI de 104 teclas.
 *
 * Existe porque hay teclas que el navegador nunca deja llegar a la VM: el
 * sistema operativo del cliente se queda con Ctrl+Alt+Supr, F11, la tecla
 * Windows y varias combinaciones con Alt. Sin esto no hay forma de desbloquear
 * una pantalla de login de Windows ni de entrar al menu de GRUB desde el panel.
 *
 * Los modificadores no se pueden "mantener apretados" con un mouse, asi que
 * tienen tres estados en vez de dos: apagado -> armado (se aplica a la proxima
 * tecla y se suelta) -> trabado (se queda hasta que lo suelten). Es el modelo de
 * los teclados de accesibilidad y es el unico que funciona con un solo puntero.
 */

const MOD_KEYSYM: Record<ModifierId, number> = {
  ctrl: KEYSYM.CtrlL,
  alt: KEYSYM.AltL,
  shift: KEYSYM.ShiftL,
  super: KEYSYM.SuperL
}

const MOD_IDS: ModifierId[] = ['ctrl', 'alt', 'shift', 'super']

/** Apagado -> armado (un solo uso) -> trabado (hasta soltarlo). */
type ModState = 'off' | 'armed' | 'locked'

export interface KeyboardTarget {
  sendKey (keysym: number, code: string | null, down?: boolean): void
  sendCtrlAltDel (): void
}

const NO_MODS: Record<ModifierId, ModState> = { ctrl: 'off', alt: 'off', shift: 'off', super: 'off' }

// --- Tamaño del teclado -----------------------------------------------------

/** Filas del bloque principal: cuánto crece el teclado por cada píxel de `--kh`. */
const ROWS = 6

/** Límites del tamaño automático: legible sin comerse la pantalla. */
const AUTO_MIN = 26
const AUTO_MAX = 38

/**
 * Límites del tamaño manual. El piso baja bastante más que el automático
 * a propósito: el automático evita que el teclado se vuelva ilegible SOLO,
 * pero si el usuario lo achica a mano es porque quiere recuperar pantalla y
 * sabe lo que está haciendo. Puede volver a agrandarlo con el mismo gesto.
 */
const DRAG_MIN = 18
const DRAG_MAX = 56

const SIZE_KEY = 'vpscp_kbd_kh'

/** Tamaño de tecla que le corresponde a un ancho de ventana. */
function autoKeyHeight (width: number): number {
  return Math.max(AUTO_MIN, Math.min(width * 0.04, AUTO_MAX))
}

function loadSavedSize (): number | null {
  const raw = localStorage.getItem(SIZE_KEY)
  if (!raw) return null
  const n = Number(raw)
  return Number.isFinite(n) && n >= DRAG_MIN && n <= DRAG_MAX ? n : null
}

export function OnScreenKeyboard ({ target, disabled }: { target: KeyboardTarget | null, disabled?: boolean }) {
  const t = useT()
  const etiqueta = (v?: string) => (v?.startsWith('console.key.') ? t(v) : v)
  const [mods, setMods] = useState<Record<ModifierId, ModState>>(NO_MODS)
  const [pressed, setPressed] = useState<string | null>(null)
  const [capsOn, setCapsOn] = useState(false)
  const [text, setText] = useState('')

  // Tamaño del teclado. `manualSize` en null significa "automático": lo decide
  // el ancho de la ventana. En cuanto el usuario arrastra, su elección manda y
  // deja de seguir a la ventana.
  const [manualSize, setManualSize] = useState<number | null>(loadSavedSize)
  const [autoSize, setAutoSize] = useState(() => autoKeyHeight(window.innerWidth))
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ startY: number, startSize: number } | null>(null)

  const keyHeight = manualSize ?? autoSize

  useEffect(() => {
    const onResize = () => setAutoSize(autoKeyHeight(window.innerWidth))
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const applySize = useCallback((size: number) => {
    const clamped = Math.round(Math.max(DRAG_MIN, Math.min(size, DRAG_MAX)))
    setManualSize(clamped)
    try { localStorage.setItem(SIZE_KEY, String(clamped)) } catch { /* modo privado */ }
  }, [])

  const resetSize = useCallback(() => {
    setManualSize(null)
    try { localStorage.removeItem(SIZE_KEY) } catch { /* modo privado */ }
  }, [])

  /**
   * Redimensionado por arrastre desde la barra superior.
   *
   * Va con Pointer Events y no con touch/mouse por separado porque unifica
   * dedo, mouse y lápiz en un solo camino. `setPointerCapture` es lo que hace
   * que el gesto siga funcionando aunque el dedo se salga de la barra —sin eso
   * el arrastre se corta apenas te desviás unos píxeles— y `touch-action: none`
   * evita que el navegador se quede con el gesto para hacer scroll.
   *
   * El divisor por filas hace que el movimiento sea 1:1: mover el dedo 60px
   * hacia arriba agranda el teclado exactamente 60px de alto.
   */
  function onHandleDown (e: React.PointerEvent<HTMLDivElement>) {
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { startY: e.clientY, startSize: keyHeight }
    setDragging(true)
  }

  function onHandleMove (e: React.PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current
    if (!drag) return
    applySize(drag.startSize + (drag.startY - e.clientY) / ROWS)
  }

  function onHandleUp (e: React.PointerEvent<HTMLDivElement>) {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    dragRef.current = null
    setDragging(false)
  }

  const off = disabled || !target
  const shiftOn = mods.shift !== 'off'

  function cycleModifier (id: ModifierId) {
    setMods((m) => ({ ...m, [id]: m[id] === 'off' ? 'armed' : m[id] === 'armed' ? 'locked' : 'off' }))
  }

  /**
   * Pulsa una tecla con los modificadores activos alrededor.
   *
   * El panel traduce cada keysym a un scancode de PS/2 (ver spiceTarget.ts), y un
   * scancode no tiene noción de mayúscula: quien decide el caso es el estado de
   * la tecla Shift dentro del huésped. Por eso, con Shift activo, se manda el
   * keysym de la versión con Shift (`!` en vez de `1`) Y ADEMÁS se rodea de
   * Shift-down / Shift-up: QEMU no lo inyecta por su cuenta para los símbolos.
   */
  function press (key: KeyDef) {
    if (off || key.spacer || !target) return

    // Los modificadores no se escriben: se arman.
    if (key.mod) {
      cycleModifier(key.mod)
      setPressed(key.id)
      setTimeout(() => setPressed(null), 120)
      return
    }

    const active = MOD_IDS.filter((id) => mods[id] !== 'off')
    const keysym = shiftOn && key.shiftKeysym ? key.shiftKeysym : key.keysym

    for (const id of active) target.sendKey(MOD_KEYSYM[id], null, true)
    target.sendKey(keysym, null, true)
    target.sendKey(keysym, null, false)
    for (const id of [...active].reverse()) target.sendKey(MOD_KEYSYM[id], null, false)

    // Bloq Mayús se manda como cualquier tecla (el estado real lo lleva el
    // huésped); acá solo se refleja el led para que el usuario se ubique.
    if (key.keysym === KEYSYM.CapsLock) setCapsOn((v) => !v)

    // Los armados se sueltan tras una tecla; los trabados se quedan.
    if (MOD_IDS.some((id) => mods[id] === 'armed')) {
      setMods((m) => {
        const next = { ...m }
        for (const id of MOD_IDS) if (next[id] === 'armed') next[id] = 'off'
        return next
      })
    }

    setPressed(key.id)
    setTimeout(() => setPressed(null), 120)
  }

  /**
   * Escribe una cadena carácter por carácter (útil para pegar contraseñas).
   * Misma lógica de Shift explícito que `press`, pero recorriendo el texto.
   */
  async function sendText () {
    if (!target || !text) return
    const t = target

    for (const c of text) {
      const keysym = c === '\n' ? KEYSYM.Return : c.codePointAt(0)!
      const shifted = needsShift(c)

      if (shifted) t.sendKey(KEYSYM.ShiftL, null, true)
      t.sendKey(keysym, null, true)
      t.sendKey(keysym, null, false)
      if (shifted) t.sendKey(KEYSYM.ShiftL, null, false)

      // Una ráfaga sin pausa hace que el huésped pierda pulsaciones y el texto
      // llegue incompleto o desordenado.
      await new Promise((resolve) => setTimeout(resolve, 12))
    }
    setText('')
  }

  /**
   * Una tecla. El ancho va como `flex-grow` para que la fila escale sola.
   *
   * Es una función de render y no un componente: declarar un componente dentro
   * de otro hace que React lo trate como un tipo nuevo en cada render y remonte
   * el subárbol entero — con 104 teclas, en cada pulsación. Y el hint va como
   * `title` nativo en vez de <Tooltip>, por el mismo motivo de costo.
   */
  function renderKey (k: KeyDef, spanRows?: number, spanCols?: number) {
    if (k.spacer) return <Box key={k.id} sx={{ flex: `${k.w ?? 1} 1 0`, minWidth: 0 }} />

    const modState = k.mod ? mods[k.mod] : 'off'
    const lit = modState !== 'off' || (k.keysym === KEYSYM.CapsLock && capsOn)
    const isDown = pressed === k.id
    const hint = k.mod
      ? t('console.modHint', { key: etiqueta(k.title) || etiqueta(k.label) || '' })
      : etiqueta(k.title)

    return (
      <Box
        key={k.id}
        component="button"
        type="button"
        disabled={off}
        title={hint}
        onClick={() => press(k)}
        sx={{
          flex: spanRows || spanCols ? undefined : `${k.w ?? 1} 1 0`,
          gridRow: spanRows ? `span ${spanRows}` : undefined,
          gridColumn: spanCols ? `span ${spanCols}` : undefined,
          minWidth: 0,
          height: spanRows ? 'auto' : 'var(--kh)',
          px: 0.25,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 0,
          font: 'inherit',
          cursor: off ? 'default' : 'pointer',
          borderRadius: '6px',
          border: '1px solid',
          borderColor: lit ? 'rgba(138,180,248,0.9)' : 'rgba(255,255,255,0.10)',
          bgcolor: lit ? 'rgba(26,115,232,0.55)' : '#3c4043',
          color: off ? 'rgba(255,255,255,0.35)' : '#e8eaed',
          // El relieve inferior es lo que hace que se lea como una tecla y no
          // como un botón plano; al pulsar se hunde.
          boxShadow: isDown
            ? 'inset 0 2px 4px rgba(0,0,0,0.55)'
            : 'inset 0 -2px 0 rgba(0,0,0,0.45), 0 1px 1px rgba(0,0,0,0.3)',
          transform: isDown ? 'translateY(1px)' : 'none',
          transition: 'background-color 90ms, transform 60ms, box-shadow 60ms',
          overflow: 'hidden',
          '&:hover': off ? {} : { bgcolor: lit ? 'rgba(26,115,232,0.7)' : '#4a4d51' },
          // Doble leyenda: el símbolo con Shift arriba, el normal abajo.
          '& .legend-top': {
            fontSize: 'calc(var(--kh) * 0.30)',
            lineHeight: 1.05,
            color: shiftOn ? '#8ab4f8' : 'rgba(232,234,237,0.62)'
          },
          '& .legend-main': {
            fontSize: k.small ? 'calc(var(--kh) * 0.27)' : 'calc(var(--kh) * 0.38)',
            lineHeight: 1.1,
            fontWeight: 500,
            whiteSpace: 'nowrap',
            textOverflow: 'ellipsis',
            overflow: 'hidden',
            maxWidth: '100%'
          }
        }}
      >
        {k.shiftLabel && <span className="legend-top">{k.shiftLabel}</span>}
        <span className="legend-main">{etiqueta(k.label)}</span>
        {/* Punto de estado del modificador: armado (hueco) vs trabado (lleno). */}
        {modState !== 'off' && (
          <Box sx={{
            width: 5, height: 5, mt: '2px', borderRadius: '50%',
            border: '1px solid #8ab4f8',
            bgcolor: modState === 'locked' ? '#8ab4f8' : 'transparent'
          }} />
        )}
      </Box>
    )
  }

  const armedLabels = MOD_IDS.filter((id) => mods[id] !== 'off')

  return (
    <Box sx={{ bgcolor: '#202124', borderTop: 1, borderColor: 'rgba(255,255,255,0.12)' }}>
      {/* Barra de arrastre: achica y agranda el teclado. Ocupa todo el ancho y
          38px de alto para que sea un blanco cómodo para el dedo, aunque el
          "agarre" que se ve sea una pastilla chica. */}
      <Box
        role="separator"
        aria-label={t('console.resizeKeyboard')}
        aria-orientation="horizontal"
        aria-valuenow={Math.round(keyHeight)}
        aria-valuemin={DRAG_MIN}
        aria-valuemax={DRAG_MAX}
        tabIndex={0}
        onPointerDown={onHandleDown}
        onPointerMove={onHandleMove}
        onPointerUp={onHandleUp}
        onPointerCancel={onHandleUp}
        onDoubleClick={resetSize}
        onKeyDown={(e) => {
          if (e.key === 'ArrowUp') { e.preventDefault(); applySize(keyHeight + 2) }
          if (e.key === 'ArrowDown') { e.preventDefault(); applySize(keyHeight - 2) }
          if (e.key === 'Home') { e.preventDefault(); resetSize() }
        }}
        sx={{
          height: 38,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: 1.5,
          cursor: 'ns-resize',
          // Sin esto el navegador se queda con el gesto para hacer scroll y el
          // arrastre con el dedo directamente no funciona.
          touchAction: 'none',
          userSelect: 'none',
          bgcolor: dragging ? 'rgba(138,180,248,0.16)' : 'transparent',
          transition: 'background-color 120ms',
          '&:hover .agarre': { bgcolor: '#8ab4f8' },
          '&:focus-visible': { outline: '2px solid #8ab4f8', outlineOffset: -2 }
        }}
      >
        <Box className="agarre" sx={{
          width: 44, height: 5, borderRadius: 3,
          bgcolor: dragging ? '#8ab4f8' : 'rgba(255,255,255,0.35)',
          transition: 'background-color 120ms'
        }} />
        <Typography variant="caption" sx={{ color: dragging ? '#8ab4f8' : 'rgba(255,255,255,0.45)' }}>
          {dragging
            ? `${Math.round(keyHeight)} px`
            : (manualSize ? t('console.dragToResizeAuto') : t('console.dragToResize'))}
        </Typography>
      </Box>

      {/* Barra de utilidades: lo que no es una tecla física. */}
      <Stack
        direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap
        sx={{ px: 1.5, py: 1, borderBottom: '1px solid rgba(255,255,255,0.08)' }}
      >
        <Tooltip title={t('console.comboOnlyHere')}>
          <span>
            {/* `textTransform: none` a propósito: el tema pone todos los botones
                en mayúsculas, pero esto no es un rótulo sino el nombre literal
                de una combinación de teclas, y "CTRL+ALT+SUPR" se reconoce peor. */}
            <Button size="small" variant="contained" color="warning" disabled={off}
              sx={{ minWidth: 0, px: 1.25, py: 0.4, fontSize: 12, textTransform: 'none' }}
              onClick={() => target?.sendCtrlAltDel()}>
              {t('console.ctrlAltDel')}
            </Button>
          </span>
        </Tooltip>

        {armedLabels.length > 0 && (
          <Typography variant="caption" sx={{ color: '#8ab4f8' }}>
            {armedLabels.map((id) => id.toUpperCase()).join(' + ')} activo
          </Typography>
        )}
        {armedLabels.length > 0 && (
          <Button size="small" sx={{ minWidth: 0, px: 1, fontSize: 11, color: '#9aa0a6' }}
            onClick={() => setMods(NO_MODS)}>
            soltar
          </Button>
        )}

        <Box sx={{ flexGrow: 1 }} />

        {manualSize !== null && (
          <Tooltip title={t('console.resetSize')}>
            <Button size="small" sx={{ minWidth: 0, px: 1, fontSize: 11, color: '#9aa0a6' }}
              onClick={resetSize}>
              {t('console.autoSize')}
            </Button>
          </Tooltip>
        )}

        <TextField
          size="small"
          placeholder={t('console.typePlaceholder')}
          value={text}
          disabled={off}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); sendText() } }}
          sx={{
            width: { xs: '100%', sm: 340 },
            '& .MuiOutlinedInput-root': { bgcolor: '#2b2c2f', color: '#e8eaed', fontSize: 13 },
            '& .MuiOutlinedInput-notchedOutline': { borderColor: 'rgba(255,255,255,0.15)' },
            '& input::placeholder': { color: '#9aa0a6', opacity: 1 }
          }}
        />
        <IconButton size="small" disabled={off || !text} onClick={sendText} aria-label={t('common.a11y.sendText')}
          sx={{ color: '#8ab4f8' }}>
          <SendIcon fontSize="small" />
        </IconButton>
      </Stack>

      {/* El teclado. `--kh` es la altura de una tecla y de ella sale TODO lo
          demás: el ancho de cada tecla (vía flex-grow), el ancho total del
          teclado y las tipografías.

          El valor sale de `keyHeight` (estado de React) y no de un `clamp()` en
          CSS porque tiene que poder cambiarlo el arrastre del usuario. La misma
          fórmula del clamp vive ahora en `autoKeyHeight`, con su piso de 26px:
          sin él, en un teléfono de 360px las teclas caían a 17px con leyendas
          de 7px — escalaba, sí, pero era ilegible. Por debajo del piso el
          teclado deja de encoger y el contenedor scrollea en horizontal.

          El techo de 38px evita el problema opuesto: que en pantallas anchas
          las teclas se estiren en vez de quedarse en su tamaño natural. */}
      <Box sx={{
        '--kh': `${keyHeight}px`,
        '--kg': { xs: '2px', sm: '3px' },
        overflowX: 'auto',
        px: 1,
        py: 1.25
      }}>
        {/* Ancho fijo derivado de `--kh`: 19 unidades sin pad numérico, 23.5
            con él. `margin-inline: auto` centra cuando sobra lugar y, cuando
            falta, la especificación lo resuelve a 0 — así que el teclado queda
            pegado al borde izquierdo y se scrollea, sin recortarse. */}
        <Box sx={{
          width: { xs: 'calc(var(--kh) * 19)', md: 'calc(var(--kh) * 23.5)' },
          marginInline: 'auto',
          display: 'flex',
          gap: 'calc(var(--kh) * 0.32)',
          alignItems: 'flex-start'
        }}>
          {/* Bloque principal: 6 filas que suman 15u cada una. */}
          <Box sx={{ flex: '15 1 0', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 'var(--kg)' }}>
            {MAIN_ROWS.map((row, i) => (
              <Box key={i} sx={{ display: 'flex', gap: 'var(--kg)', height: 'var(--kh)' }}>
                {row.map((k) => renderKey(k))}
              </Box>
            ))}
          </Box>

          {/* Clúster de edición + flechas en T invertida. */}
          <Box sx={{
            flex: '3 1 0', minWidth: 0,
            display: 'grid',
            gridTemplateColumns: 'repeat(3, 1fr)',
            gridAutoRows: 'var(--kh)',
            gap: 'var(--kg)'
          }}>
            {NAV_GRID.map((k, i) => k ? renderKey(k) : <Box key={`hueco-${i}`} />)}
          </Box>

          {/* Pad numérico: se esconde en ventanas angostas, donde robaría ancho
              a las teclas que de verdad se usan en una consola. */}
          <Box sx={{
            flex: '4 1 0', minWidth: 0,
            display: { xs: 'none', md: 'grid' },
            gridTemplateColumns: 'repeat(4, 1fr)',
            gridAutoRows: 'var(--kh)',
            gap: 'var(--kg)'
          }}>
            {/* La fila de función no existe en el pad: hueco para alinear. */}
            <Box sx={{ gridColumn: 'span 4' }} />
            {NUMPAD_CELLS.map((cell) => renderKey(cell.key, cell.rowSpan, cell.colSpan))}
          </Box>
        </Box>
      </Box>
    </Box>
  )
}
