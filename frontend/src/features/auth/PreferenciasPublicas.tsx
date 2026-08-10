import { useState } from 'react'
import { Box, IconButton, ListItemIcon, ListItemText, Menu, MenuItem, Stack, Tooltip } from '@mui/material'
import LanguageIcon from '@mui/icons-material/LanguageOutlined'
import PaletteIcon from '@mui/icons-material/PaletteOutlined'
import CheckIcon from '@mui/icons-material/Check'
import { useI18nStore } from '../../i18n/store'
import { LOCALES, type Locale } from '../../i18n/locale'
import { useThemeStore } from '../../theme/themeStore'
import { THEMES } from '../../theme/catalog'
import { useT } from '../../i18n/t'

/**
 * Idioma y tema para quien todavía no tiene sesión.
 *
 * Los dos selectores del panel vivían **detrás del login** (`ProfilePage`), así
 * que quien llegaba a la pantalla de ingreso con el idioma o el tema equivocados
 * no tenía forma de arreglarlo hasta después de entrar.
 *
 * ------------------------------------------------------------------------
 * ACÁ NO SE GUARDA NADA, Y ESO ES CORRECTO
 * ------------------------------------------------------------------------
 *
 * `setLocale` y `setThemeId` ya escriben en `localStorage` por su cuenta
 * (`vpscp_lang`, `vpscp_theme` + `vpscp_theme_bg`), así que lo elegido acá
 * sobrevive a la recarga y al cierre de la pestaña sin que este componente
 * llame a ninguna API. No hay mutación ni react-query porque no hay sesión a la
 * cual asociar la preferencia.
 *
 * Lo que sí es una consecuencia a conocer: **al iniciar sesión, la preferencia
 * de la CUENTA pisa a la del dispositivo** (`AppProviders` aplica lo que trae
 * `/auth/me`). Es lo correcto —si no, tocar el tema en el login le cambiaría la
 * configuración guardada a la próxima persona que entre en esa máquina—, y por
 * eso el registro manda los dos valores en el alta: ver `RegisterPage`.
 *
 * ------------------------------------------------------------------------
 * DOS ÍCONOS Y NO DOS `TextField select`
 * ------------------------------------------------------------------------
 *
 * Un `select` con etiqueta mide 56 px de alto en una barra de 64, y en un
 * teléfono no entra al lado del nombre del panel. Además sus colores salen de
 * `text.*` y `divider`, que sobre una barra `appBar` —oscura en seis de los
 * siete temas— habría que pisar a mano, tema por tema. Un `IconButton` dentro
 * de un `AppBar` hereda `color: inherit` y ya se ve bien en los siete, que es el
 * mismo mecanismo del que dependen el botón de menú y el de la cuenta en
 * `AppShell`. Y el `Menu` se pinta sobre `paper`, que es donde las muestras de
 * color de cada tema se leen de verdad.
 */
export function PreferenciasPublicas () {
  const t = useT()
  const locale = useI18nStore((s) => s.locale)
  const setLocale = useI18nStore((s) => s.setLocale)
  const themeId = useThemeStore((s) => s.id)
  const setThemeId = useThemeStore((s) => s.setThemeId)

  const [anclaIdioma, setAnclaIdioma] = useState<null | HTMLElement>(null)
  const [anclaTema, setAnclaTema] = useState<null | HTMLElement>(null)

  return (
    // `flexShrink: 0`: los dos botones no se achican nunca. Lo que cede cuando
    // no hay ancho es el nombre del panel, que lleva `noWrap` y se recorta.
    <Stack direction="row" spacing={0.5} sx={{ flexShrink: 0 }}>
      <Tooltip title={t('common.a11y.language')}>
        <IconButton
          color="inherit" size="small"
          onClick={(e) => setAnclaIdioma(e.currentTarget)}
          aria-label={t('common.a11y.language')}
          aria-haspopup="menu"
          aria-expanded={Boolean(anclaIdioma) || undefined}
        >
          <LanguageIcon />
        </IconButton>
      </Tooltip>
      <Menu anchorEl={anclaIdioma} open={Boolean(anclaIdioma)} onClose={() => setAnclaIdioma(null)}>
        {LOCALES.map((l) => (
          <MenuItem
            key={l}
            selected={l === locale}
            onClick={() => { setLocale(l as Locale); setAnclaIdioma(null) }}
          >
            <ListItemText primary={t(`profile.language.${l}`)} />
            {l === locale && <CheckIcon fontSize="small" color="primary" sx={{ ml: 2 }} />}
          </MenuItem>
        ))}
      </Menu>

      <Tooltip title={t('common.a11y.theme')}>
        <IconButton
          color="inherit" size="small"
          onClick={(e) => setAnclaTema(e.currentTarget)}
          aria-label={t('common.a11y.theme')}
          aria-haspopup="menu"
          aria-expanded={Boolean(anclaTema) || undefined}
        >
          <PaletteIcon />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anclaTema} open={Boolean(anclaTema)} onClose={() => setAnclaTema(null)}
        slotProps={{ paper: { sx: { maxHeight: 380 } } }}
      >
        {THEMES.map((def) => (
          <MenuItem
            key={def.id}
            selected={def.id === themeId}
            onClick={() => { setThemeId(def.id); setAnclaTema(null) }}
          >
            <ListItemIcon>
              {/* Las mismas tres franjas de la tarjeta del perfil —barra,
                  superficie y acento—, en chico. Alcanzan para reconocer un tema
                  sin leer su nombre, y salen de los tokens, así que un tema nuevo
                  aparece acá sin tocar este archivo. */}
              <Box sx={{
                display: 'flex', width: 28, height: 16, borderRadius: 0.5,
                overflow: 'hidden', border: 1, borderColor: 'divider'
              }}
              >
                <Box sx={{ flex: 2, bgcolor: def.tokens.appBar }} />
                <Box sx={{ flex: 3, bgcolor: def.tokens.paper }} />
                <Box sx={{ flex: 1, bgcolor: def.tokens.primary }} />
              </Box>
            </ListItemIcon>
            <ListItemText primary={t(def.label)} />
            {def.id === themeId && <CheckIcon fontSize="small" color="primary" sx={{ ml: 2 }} />}
          </MenuItem>
        ))}
      </Menu>
    </Stack>
  )
}
