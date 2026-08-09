import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  Box, InputBase, Paper, Popper, List, ListItemButton, ListItemIcon, ListItemText,
  Typography, ClickAwayListener, Divider, alpha
} from '@mui/material'
import SearchIcon from '@mui/icons-material/Search'
import DnsIcon from '@mui/icons-material/DnsOutlined'
import PeopleIcon from '@mui/icons-material/PeopleOutline'
import LayersIcon from '@mui/icons-material/LayersOutlined'
import PublicIcon from '@mui/icons-material/PublicOutlined'
import { useGlobalSearch, KIND_LABEL, type ResultKind, type SearchResult } from './useGlobalSearch'
import { useT } from '../../i18n/t'

const KIND_ICON: Record<ResultKind, JSX.Element> = {
  vm: <DnsIcon fontSize="small" />,
  user: <PeopleIcon fontSize="small" />,
  template: <LayersIcon fontSize="small" />,
  ip: <PublicIcon fontSize="small" />
}

/**
 * El buscador de la barra superior, al estilo del de la consola de Google Cloud.
 *
 * Lo que lo separa de "una caja de texto": los resultados van agrupados por
 * tipo, las flechas los recorren, Enter navega al resaltado y Esc cierra. Sin
 * teclado, un buscador global obliga a soltar las manos y deja de usarse.
 */
export function GlobalSearch () {
  const t = useT()
  const navigate = useNavigate()
  const [term, setTerm] = useState('')
  const [open, setOpen] = useState(false)
  const [cursor, setCursor] = useState(0)
  const anchorRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const { results, grouped } = useGlobalSearch(term, open)

  useEffect(() => { setCursor(0) }, [term])

  // "/" enfoca el buscador desde cualquier lado, salvo que ya se este
  // escribiendo en otro campo.
  useEffect(() => {
    function onKey (e: KeyboardEvent) {
      if (e.key !== '/' || e.ctrlKey || e.metaKey) return
      const el = document.activeElement
      const typing = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ||
        (el as HTMLElement | null)?.isContentEditable
      if (typing) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  function go (r: SearchResult) {
    navigate(r.path)
    setTerm('')
    setOpen(false)
    inputRef.current?.blur()
  }

  function onKeyDown (e: React.KeyboardEvent) {
    if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); return }
    if (!results.length) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => (c + 1) % results.length) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => (c - 1 + results.length) % results.length) }
    else if (e.key === 'Enter') { e.preventDefault(); go(results[cursor] || results[0]) }
  }

  // Indice global (para el resaltado) a partir de la posicion dentro del grupo.
  let flatIndex = -1

  return (
    <ClickAwayListener onClickAway={() => setOpen(false)}>
      {/* Sin tope de ancho: el buscador se estira hasta donde llegue la barra y
          empuja el avatar al borde derecho. */}
      <Box sx={{ flexGrow: 1, minWidth: 0, mx: { xs: 1, md: 3 } }}>
        <Box
          ref={anchorRef}
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 1,
            px: 1.5,
            height: 40,
            borderRadius: 1,
            bgcolor: (t) => alpha(t.palette.common.white, open ? 1 : 0.18),
            color: (t) => (open ? t.palette.text.primary : t.palette.common.white),
            transition: 'background-color .15s'
          }}
        >
          <SearchIcon fontSize="small" />
          <InputBase
            inputRef={inputRef}
            value={term}
            onChange={(e) => { setTerm(e.target.value); setOpen(true) }}
            onFocus={() => setOpen(true)}
            onKeyDown={onKeyDown}
            placeholder={t('common.search.placeholder')}
            sx={{
              flexGrow: 1,
              color: 'inherit',
              fontSize: 14,
              '& input::placeholder': { color: 'inherit', opacity: open ? 0.6 : 0.9 }
            }}
          />
        </Box>

        <Popper
          open={open && term.trim().length >= 2}
          anchorEl={anchorRef.current}
          placement="bottom-start"
          style={{ zIndex: 1300, width: anchorRef.current?.clientWidth }}
        >
          <Paper variant="outlined" sx={{ mt: 0.5, maxHeight: 460, overflowY: 'auto' }}>
            {!results.length && (
              <Typography variant="body2" color="text.secondary" sx={{ p: 2 }}>
                {t('common.search.noResultsFor', { query: term })}
              </Typography>
            )}
            {grouped.map(([kind, items], gi) => (
              <Box key={kind}>
                {gi > 0 && <Divider />}
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ px: 2, pt: 1.5, pb: 0.5, display: 'block', fontWeight: 500 }}
                >
                  {KIND_LABEL[kind]}
                </Typography>
                <List dense disablePadding>
                  {items.map((r) => {
                    flatIndex += 1
                    const selected = flatIndex === cursor
                    return (
                      <ListItemButton key={r.id} selected={selected} onClick={() => go(r)}>
                        <ListItemIcon sx={{ minWidth: 36, color: 'text.secondary' }}>{KIND_ICON[r.kind]}</ListItemIcon>
                        <ListItemText
                          primary={r.title}
                          secondary={r.subtitle}
                          slotProps={{
                            primary: { variant: 'body2' },
                            secondary: { variant: 'caption' }
                          }}
                        />
                      </ListItemButton>
                    )
                  })}
                </List>
              </Box>
            ))}
          </Paper>
        </Popper>
      </Box>
    </ClickAwayListener>
  )
}
