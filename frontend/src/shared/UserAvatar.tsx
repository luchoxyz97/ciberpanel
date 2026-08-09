import { Avatar, type SxProps, type Theme } from '@mui/material'
import { avatarUrl } from '../api/client'

/**
 * Foto de perfil, con las iniciales de respaldo.
 *
 * El respaldo es **gratis**: MUI renderiza los `children` cuando `src` es
 * `undefined` y **también cuando la imagen falla al cargar**. Eso último cubre
 * el caso real de una clave que quedó guardada en un store viejo después de que
 * el usuario borró su foto — sin escribir un `onError`.
 */

interface Props {
  name?: string | null
  email?: string | null
  avatarKey?: string | null
  size?: number
  sx?: SxProps<Theme>
}

function inicial (name?: string | null, email?: string | null): string {
  return (name || email || '?').trim().slice(0, 1).toUpperCase()
}

export function UserAvatar ({ name, email, avatarKey, size = 32, sx }: Props) {
  return (
    <Avatar
      src={avatarUrl(avatarKey)}
      alt={name || email || ''}
      sx={{ width: size, height: size, fontSize: Math.round(size * 0.45), ...sx }}
    >
      {inicial(name, email)}
    </Avatar>
  )
}
