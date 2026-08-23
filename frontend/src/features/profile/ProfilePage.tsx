import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Box, Button, Card, CardContent, Chip, Divider, MenuItem, Stack, TextField, Typography
} from '@mui/material'
import CheckIcon from '@mui/icons-material/Check'
import { authApi } from '../../api/endpoints'
import { ciberApi } from '../../api/ciber'
import { useAuthStore } from '../../auth/store'
import { useAuthMe, AUTH_ME_KEY } from '../../auth/useAuthMe'
import { PageHeader } from '../../shared/PageHeader'
import { ErrorAlert } from '../../shared/ErrorAlert'
import { UserAvatar } from '../../shared/UserAvatar'
import { useToast } from '../../shared/useToast'
import { errorMessage, erroresPorCampo } from '../../shared/errorMessage'
import { redimensionarAvatar, ImagenInvalida } from '../../shared/resizeImage'
import { THEMES, type ThemeId } from '../../theme/catalog'
import { useThemeStore } from '../../theme/themeStore'
import { useI18nStore } from '../../i18n/store'
import { LOCALES, type Locale } from '../../i18n/locale'
import { useT } from '../../i18n/t'

const PASSWORD_MIN = 10

/**
 * Perfil: datos, apariencia, idioma, foto y contraseña.
 *
 * Antes era una tarjeta de solo lectura sin una sola acción.
 *
 * ------------------------------------------------------------------------
 * LA MISMA PANTALLA EN LOS DOS LADOS, MENOS LA APARIENCIA
 * ------------------------------------------------------------------------
 *
 * Esta pantalla se monta dos veces: en `/profile` adentro del panel de
 * administración y en `/ciber/perfil` adentro de la cara del cliente (ver
 * `App.tsx`). Es a propósito —los datos de la cuenta, la foto y la contraseña
 * son los mismos— y la única diferencia es el marco.
 *
 * La única: el SELECTOR DE TEMA no se muestra del lado del cliente. Esa cara
 * tiene una estética propia —la ciudad, el vidrio y el neón de `theme/ciber`—
 * que no se pinta con los tokens del tema, así que ahí las siete opciones no
 * cambiaban nada de lo que la persona estaba mirando. Un control que no hace
 * nada es peor que un control que falta, y por eso se apaga con `conTema`
 * en vez de dejarse ahí «por las dudas».
 *
 * @param conTema Mostrar el selector de tema. Verdadero en el panel, falso en
 *                la cara del cliente.
 */
export function ProfilePage ({ conTema = true }: { conTema?: boolean } = {}) {
  const t = useT()
  const qc = useQueryClient()
  const { toast, setToast } = useToast()
  const { data: user } = useAuthMe()
  const setUser = useAuthStore((s) => s.setUser)

  const themeId = useThemeStore((s) => s.id)
  const setThemeId = useThemeStore((s) => s.setThemeId)
  const locale = useI18nStore((s) => s.locale)
  const setLocale = useI18nStore((s) => s.setLocale)

  const saldo = useQuery({ queryKey: ['ciber', 'saldo'], queryFn: ciberApi.saldo })

  const [nombre, setNombre] = useState('')
  const [error, setError] = useState<string | null>(null)

  useEffect(() => { if (user) setNombre(user.full_name) }, [user])

  /** Refleja en el store y en la caché lo que devolvió el backend. */
  function aplicarUsuario (nuevo: typeof user) {
    if (!nuevo) return
    setUser(nuevo)
    qc.setQueryData(AUTH_ME_KEY, nuevo)
  }

  const guardarDatos = useMutation({
    mutationFn: () => authApi.updateMe({ full_name: nombre.trim() }),
    onSuccess: (u) => { aplicarUsuario(u); setToast(t('profile.account.saved')) },
    onError: (e) => setError(errorMessage(e))
  })

  // El tipo del contexto va explícito: es lo que permite revertir en `onError`
  // sin que TypeScript lo infiera como `{}`.
  const guardarTema = useMutation<typeof user, unknown, ThemeId, { anterior: ThemeId }>({
    mutationFn: (id) => authApi.updateMe({ theme: id }),
    onMutate: (id) => {
      const anterior = themeId
      // Optimista a propósito: un selector de tema con 300 ms de espera se
      // siente roto, y lo peor que puede pasar si falla es pintar mal una
      // pantalla por un instante.
      setThemeId(id)
      return { anterior }
    },
    onSuccess: (u) => { aplicarUsuario(u); setToast(t('profile.theme.applied')) },
    onError: (e, _id, contexto) => {
      // Se vuelve a lo que había: dejar el tema puesto haría creer que se guardó.
      if (contexto?.anterior) setThemeId(contexto.anterior)
      setError(errorMessage(e))
    }
  })

  const guardarIdioma = useMutation<typeof user, unknown, Locale, { anterior: Locale }>({
    mutationFn: (l) => authApi.updateMe({ locale: l }),
    onMutate: (l) => {
      const anterior = locale
      setLocale(l)
      return { anterior }
    },
    onSuccess: (u) => aplicarUsuario(u),
    onError: (e, _l, contexto) => {
      if (contexto?.anterior) setLocale(contexto.anterior)
      setError(errorMessage(e))
    }
  })

  if (!user) return null

  return (
    <Box>
      <PageHeader title={t('profile.title')} subtitle={t('profile.subtitle')} />
      <ErrorAlert error={error} onClose={() => setError(null)} />

      <Stack spacing={2} sx={{ maxWidth: 760 }}>
        <Card>
          <CardContent>
            <Stack spacing={2.5}>
              <Typography variant="subtitle1">{t('profile.account.title')}</Typography>

              <FotoDePerfil user={user} onUser={aplicarUsuario} onError={setError} onToast={setToast} />

              <TextField
                label={t('common.form.name')} value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                sx={{ maxWidth: 420 }}
              />

              <TextField
                label={t('profile.account.email')} value={user.email} disabled
                helperText={t('profile.account.emailLocked')}
                sx={{ maxWidth: 420 }}
              />

              <Box>
                <Typography variant="caption" color="text.secondary" display="block">
                  {t('profile.account.role')}
                </Typography>
                <Chip size="small" label={t(`common.role.${user.role.slug}`)} />
              </Box>

              <Divider />

              <Box>
                <Typography variant="caption" color="text.secondary" display="block">
                  Tiempo disponible
                </Typography>
                <Typography variant="h6">{saldo.data?.minutos ?? 0} min</Typography>
              </Box>

              <Box>
                <Button
                  variant="contained" onClick={() => guardarDatos.mutate()}
                  disabled={guardarDatos.isPending || !nombre.trim() || nombre.trim() === user.full_name}
                >
                  {t('common.actions.save')}
                </Button>
              </Box>
            </Stack>
          </CardContent>
        </Card>

        {/* Sólo en el panel: ver la nota de arriba. */}
        {conTema && (
          <Card>
            <CardContent>
              <Stack spacing={2}>
                <Box>
                  <Typography variant="subtitle1">{t('profile.theme.title')}</Typography>
                  <Typography variant="body2" color="text.secondary">{t('profile.theme.hint')}</Typography>
                </Box>
  
                <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr 1fr', sm: 'repeat(3, 1fr)' }, gap: 1.5 }}>
                  {THEMES.map((def) => {
                    const activo = def.id === themeId
                    return (
                      <Card
                        key={def.id}
                        variant="outlined"
                        onClick={() => guardarTema.mutate(def.id)}
                        sx={{
                          cursor: 'pointer',
                          borderColor: activo ? 'primary.main' : 'divider',
                          borderWidth: activo ? 2 : 1,
                          overflow: 'hidden'
                        }}
                      >
                        {/* Tres franjas con los colores reales del tema: barra,
                            superficie y acento. Alcanza para reconocerlo sin
                            aplicarlo. */}
                        <Box sx={{ display: 'flex', height: 44 }}>
                          <Box sx={{ flex: 2, bgcolor: def.tokens.appBar }} />
                          <Box sx={{ flex: 3, bgcolor: def.tokens.paper }} />
                          <Box sx={{ flex: 1, bgcolor: def.tokens.primary }} />
                        </Box>
                        <Box sx={{ p: 1.25 }}>
                          <Stack direction="row" spacing={0.5} alignItems="center">
                            {activo && <CheckIcon fontSize="small" color="primary" />}
                            <Typography variant="body2" noWrap>{t(def.label)}</Typography>
                          </Stack>
                          <Typography variant="caption" color="text.secondary" noWrap display="block">
                            {t(def.hint)}
                          </Typography>
                        </Box>
                      </Card>
                    )
                  })}
                </Box>
              </Stack>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardContent>
            <Stack spacing={2}>
              <Box>
                <Typography variant="subtitle1">{t('profile.language.title')}</Typography>
                <Typography variant="body2" color="text.secondary">{t('profile.language.hint')}</Typography>
              </Box>
              <TextField
                select value={locale} onChange={(e) => guardarIdioma.mutate(e.target.value as Locale)}
                sx={{ maxWidth: 260 }}
              >
                {LOCALES.map((l) => (
                  <MenuItem key={l} value={l}>{t(`profile.language.${l}`)}</MenuItem>
                ))}
              </TextField>
            </Stack>
          </CardContent>
        </Card>

        <CambiarContraseña onError={setError} onToast={setToast} />
      </Stack>

      {toast}
    </Box>
  )
}

function FotoDePerfil ({ user, onUser, onError, onToast }: {
  user: NonNullable<ReturnType<typeof useAuthMe>['data']>
  onUser: (u: typeof user) => void
  onError: (m: string) => void
  onToast: (m: string) => void
}) {
  const t = useT()
  const qc = useQueryClient()
  const [subiendo, setSubiendo] = useState(false)

  async function refrescarUsuario () {
    // El PUT devuelve solo la clave: se relee el usuario para que el store y la
    // caché queden con la forma completa que espera `publicUser`.
    const u = await authApi.me()
    onUser(u)
    qc.setQueryData(AUTH_ME_KEY, u)
  }

  async function subir (file: File) {
    setSubiendo(true)
    try {
      const dataUrl = await redimensionarAvatar(file)
      await authApi.setAvatar(dataUrl)
      await refrescarUsuario()
      onToast(t('profile.photo.updated'))
    } catch (e) {
      if (e instanceof ImagenInvalida) {
        onError(e.motivo === 'no-imagen'
          ? t('profile.photo.notImage')
          : e.motivo === 'demasiado-grande' ? t('profile.photo.tooBig') : t('profile.photo.failed'))
      } else {
        onError(errorMessage(e))
      }
    } finally {
      setSubiendo(false)
    }
  }

  async function quitar () {
    setSubiendo(true)
    try {
      await authApi.removeAvatar()
      await refrescarUsuario()
      onToast(t('profile.photo.removed'))
    } catch (e) {
      onError(errorMessage(e))
    } finally {
      setSubiendo(false)
    }
  }

  return (
    <Stack direction="row" spacing={2.5} alignItems="center">
      <UserAvatar name={user.full_name} email={user.email} avatarKey={user.avatar_key} size={96} />
      <Stack spacing={0.75}>
        <Typography variant="subtitle2">{t('profile.photo.title')}</Typography>
        <Typography variant="caption" color="text.secondary">{t('profile.photo.hint')}</Typography>
        <Stack direction="row" spacing={1} sx={{ pt: 0.5 }}>
          <Button component="label" size="small" variant="outlined" disabled={subiendo}>
            {t('profile.photo.upload')}
            <input
              hidden type="file" accept="image/png,image/jpeg,image/webp"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) subir(f); e.target.value = '' }}
            />
          </Button>
          {user.avatar_key && (
            <Button size="small" color="inherit" onClick={quitar} disabled={subiendo}>
              {t('profile.photo.remove')}
            </Button>
          )}
        </Stack>
      </Stack>
    </Stack>
  )
}

function CambiarContraseña ({ onError, onToast }: { onError: (m: string) => void, onToast: (m: string) => void }) {
  const t = useT()
  const setSession = useAuthStore((s) => s.setSession)
  const user = useAuthStore((s) => s.user)

  const [form, setForm] = useState({ actual: '', nueva: '', repetir: '' })
  const [campos, setCampos] = useState<Record<string, string>>({})

  const noCoincide = form.repetir.length > 0 && form.nueva !== form.repetir

  const cambiar = useMutation({
    mutationFn: () => authApi.changePassword(form.actual, form.nueva),
    onSuccess: (r) => {
      // El backend emite tokens NUEVOS y revoca los demás: hay que guardarlos o
      // la sesión propia se cae en el próximo refresh, que es justo lo que este
      // endpoint viene a evitar.
      if (user) setSession(r.access_token, r.refresh_token, user)
      setForm({ actual: '', nueva: '', repetir: '' })
      setCampos({})
      onToast(t('profile.password.changed'))
    },
    onError: (e) => { onError(errorMessage(e)); setCampos(erroresPorCampo(e)) }
  })

  return (
    <Card>
      <CardContent>
        <Stack spacing={2.5} sx={{ maxWidth: 420 }}>
          <Box>
            <Typography variant="subtitle1">{t('profile.password.title')}</Typography>
            <Typography variant="body2" color="text.secondary">{t('profile.password.hint')}</Typography>
          </Box>

          <TextField
            label={t('profile.password.current')} type="password" value={form.actual}
            onChange={(e) => setForm({ ...form, actual: e.target.value })}
            error={Boolean(campos.current_password)} helperText={campos.current_password}
            autoComplete="current-password"
          />
          <TextField
            label={t('profile.password.new')} type="password" value={form.nueva}
            onChange={(e) => setForm({ ...form, nueva: e.target.value })}
            error={Boolean(campos.new_password)}
            helperText={campos.new_password || t('auth.register.passwordHint', { n: PASSWORD_MIN })}
            autoComplete="new-password"
          />
          <TextField
            label={t('profile.password.repeat')} type="password" value={form.repetir}
            onChange={(e) => setForm({ ...form, repetir: e.target.value })}
            error={noCoincide} helperText={noCoincide ? t('profile.password.mismatch') : undefined}
            autoComplete="new-password"
          />

          <Box>
            <Button
              variant="contained" onClick={() => cambiar.mutate()}
              disabled={cambiar.isPending || noCoincide || !form.actual || !form.nueva}
            >
              {t('profile.password.submit')}
            </Button>
          </Box>
        </Stack>
      </CardContent>
    </Card>
  )
}
