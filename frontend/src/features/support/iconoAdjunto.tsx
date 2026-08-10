import type { SvgIconComponent } from '@mui/icons-material'
import PdfIcon from '@mui/icons-material/PictureAsPdfOutlined'
import SheetIcon from '@mui/icons-material/TableChartOutlined'
import ZipIcon from '@mui/icons-material/FolderZipOutlined'
import ImageIcon from '@mui/icons-material/ImageOutlined'
import FileIcon from '@mui/icons-material/InsertDriveFileOutlined'

/**
 * Qué ícono le toca a cada tipo de adjunto.
 *
 * Mismo molde que el registro de íconos de `features/quotes/cotizables.tsx`: un
 * mapa plano y un respaldo genérico, en vez de una cadena de `if`. Agregar un
 * formato es agregar una línea.
 *
 * El respaldo es lo que hace que esto no se rompa nunca: una fila vieja, o un
 * formato que el backend acepte antes de que esta tabla se entere, sale con el
 * ícono de archivo genérico en vez de con un hueco.
 */
const POR_MIME: Record<string, SvgIconComponent> = {
  'application/pdf': PdfIcon,
  'application/vnd.ms-excel': SheetIcon,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': SheetIcon,
  'application/zip': ZipIcon,
  'application/vnd.rar': ZipIcon
}

export function iconoDeAdjunto (mime: string): SvgIconComponent {
  if (POR_MIME[mime]) return POR_MIME[mime]
  if (mime?.startsWith('image/')) return ImageIcon
  return FileIcon
}
