import { useState } from 'react'
import { IconButton, ListItemText, Menu, MenuItem, Stack, Tooltip } from '@mui/material'
import LanguageIcon from '@mui/icons-material/LanguageOutlined'
import CheckIcon from '@mui/icons-material/Check'
import { useI18nStore } from '../../i18n/store'
import { LOCALES, type Locale } from '../../i18n/locale'
import { useT } from '../../i18n/t'

/**
 * El idioma para quien todavía no tiene sesión.
 *
 * El selector del panel vive **detrás del login** (`ProfilePage`), así que quien
 * llegaba a la pantalla de ingreso con el idioma equivocado no tenía forma de
 * arreglarlo hasta después de entrar.
 *
 * ------------------------------------------------------------------------
 * ACÁ NO SE GUARDA NADA, Y ESO ES CORRECTO
 * ------------------------------------------------------------------------
 *
 * `setLocale` ya escribe en `localStorage` por su cuenta (`vpscp_lang`), así que
 * lo elegido acá sobrevive a la recarga y al cierre de la pestaña sin que este
 * componente llame a ninguna API. No hay mutación ni react-query porque no hay
 * sesión a la cual asociar la preferencia.
 *
 * Lo que sí es una consecuencia a conocer: **al iniciar sesión, la preferencia
 * de la CUENTA pisa a la del dispositivo** (`AppProviders` aplica lo que trae
 * `/auth/me`). Es lo correcto —si no, tocar el idioma en el login le cambiaría
 * la configuración guardada a la próxima persona que entre en esa máquina—, y
 * por eso el registro manda el valor en el alta: ver `RegisterPage`.
 *
 * ------------------------------------------------------------------------
 * ACÁ ESTABA TAMBIÉN EL SELECTOR DE TEMA, Y SE FUE
 * ------------------------------------------------------------------------
 *
 * El login, el registro y toda la cara del cliente tienen ahora una estética
 * propia —la ciudad de noche, el vidrio y el neón de `theme/ciber`—, que NO sale
 * de los tokens del tema y por lo tanto no cambia cuando se cambia el tema.
 * O sea que el selector estaba ahí ofreciendo siete opciones que sobre esta
 * pantalla no hacían absolutamente nada visible: un control que miente es peor
 * que un control que falta.
 *
 * Los siete temas siguen existiendo y se siguen eligiendo desde «Mi cuenta»,
 * pero **adentro del panel de administración**, que es la única parte que se
 * pinta con ellos.
 */
export function PreferenciasPublicas () {
  const t = useT()
  const locale = useI18nStore((s) => s.locale)
  const setLocale = useI18nStore((s) => s.setLocale)

  const [anclaIdioma, setAnclaIdioma] = useState<null | HTMLElement>(null)

  return (
    // `flexShrink: 0`: el botón no se achica nunca. Lo que cede cuando no hay
    // ancho es el nombre del panel, que lleva `noWrap` y se recorta.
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
    </Stack>
  )
}
